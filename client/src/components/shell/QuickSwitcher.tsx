import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { convAvatar, convTitle, otherMember, sortConversations } from '../../conv'
import { useAppState } from '../../hooks'
import type { Conversation, Me, PublicUser } from '../../types'
import { Avatar } from '../Avatar'
import { Icon } from '../Icon'
import './shell.css'

const MAX_CHATS = 40
const MAX_PEOPLE = 6
const SEARCH_DELAY_MS = 220

/**
 * Subsequence match with a bonus for substrings and word starts. Returns null when `query` does not match `text`.
 * Higher is better.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at !== -1) return 1000 - at + (at === 0 ? 500 : 0)
  let pos = 0
  let score = 0
  let prev = -2
  for (const ch of q) {
    const idx = t.indexOf(ch, pos)
    if (idx === -1) return null
    score += idx === prev + 1 ? 3 : 1
    if (idx === 0 || /[\s_\-@.]/.test(t[idx - 1])) score += 2
    prev = idx
    pos = idx + 1
  }
  return Math.min(score, 400)
}

type Row =
  | { kind: 'chat'; key: string; conv: Conversation; title: string; sub: string }
  | { kind: 'person'; key: string; user: PublicUser }

interface QuickSwitcherProps {
  me: Me
  onClose: () => void
}

/** Ctrl/Cmd+K: jump to a conversation, or start a DM with a person found by search. */
export function QuickSwitcher({ me, onClose }: QuickSwitcherProps) {
  const state = useAppState()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [people, setPeople] = useState<PublicUser[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const listId = useId()
  const returnFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return () => {
      returnFocus.current?.focus?.()
    }
  }, [])

  const q = query.trim()

  // People search, debounced. Only for queries of two characters or more.
  useEffect(() => {
    if (q.length < 2) {
      setPeople([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      api
        .searchUsers(q)
        .then((r) => {
          if (!cancelled) setPeople(r.users.filter((u) => u.id !== me.id).slice(0, MAX_PEOPLE))
        })
        .catch(() => {
          if (!cancelled) setPeople([])
        })
    }, SEARCH_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [q, me.id])

  const rows = useMemo<Row[]>(() => {
    const all = sortConversations(Object.values(state.conversations))
    const scored: { row: Row; score: number }[] = []
    const dmUserIds = new Set<number>()
    for (const c of all) {
      const other = c.type === 'dm' ? otherMember(c, me.id) : undefined
      if (other) dmUserIds.add(other.id)
      const title = convTitle(c, me.id)
      const haystack = other ? `${title} ${other.username}` : title
      const score = q ? fuzzyScore(q, haystack) : 0
      if (score === null) continue
      scored.push({
        score,
        row: {
          kind: 'chat',
          key: `chat-${c.id}`,
          conv: c,
          title,
          sub: other ? `@${other.username}` : `${c.members.length} members`,
        },
      })
    }
    // Stable sort keeps recent-first order for equal scores; with no query, all scores are 0.
    if (q) scored.sort((a, b) => b.score - a.score)
    const chats = scored.slice(0, MAX_CHATS).map((s) => s.row)
    const personRows: Row[] = people
      .filter((u) => !dmUserIds.has(u.id))
      .map((user) => ({ kind: 'person', key: `person-${user.id}`, user }))
    return [...chats, ...personRows]
  }, [state.conversations, me.id, q, people])

  const safeIndex = rows.length === 0 ? 0 : Math.min(index, rows.length - 1)
  const optionId = (i: number) => `${listId}-opt-${i}`

  useEffect(() => {
    if (rows.length === 0) return
    document.getElementById(`${listId}-opt-${safeIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [safeIndex, rows.length, listId])

  const choose = async (row: Row) => {
    if (row.kind === 'chat') {
      void actions.openConversation(row.conv.id)
      onClose()
      return
    }
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const { conversation } = await api.createDm(row.user.id)
      actions.upsertConversation(conversation)
      await actions.openConversation(conversation.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key === 'Tab') {
      // The input is the only focus stop, so Tab stays put.
      e.preventDefault()
      return
    }
    if (rows.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex((safeIndex + 1) % rows.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex((safeIndex - 1 + rows.length) % rows.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const row = rows[safeIndex]
      if (row) void choose(row)
    }
  }

  return (
    <div
      className="sc-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="qs-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Quick switcher"
        data-testid="quick-switcher"
        onKeyDown={onKeyDown}
      >
        <div className="qs-search">
          <Icon name="search" size={16} />
          <input
            className="qs-input"
            data-testid="quick-switcher-input"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={rows.length > 0 ? optionId(safeIndex) : undefined}
            aria-label="Jump to a conversation or person"
            placeholder="Jump to a conversation or person..."
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
          />
          <kbd className="sc-kbd">Esc</kbd>
        </div>

        {error && (
          <div className="form-error qs-error" role="alert">
            {error}
          </div>
        )}

        <ul id={listId} role="listbox" aria-label="Results" className="qs-list" hidden={rows.length === 0}>
          {rows.map((row, i) => {
            const selected = i === safeIndex
            const cls = `qs-item${selected ? ' active' : ''}`
            if (row.kind === 'person') {
              const u = row.user
              return (
                <li
                  key={row.key}
                  id={optionId(i)}
                  role="option"
                  aria-selected={selected}
                  className={cls}
                  data-testid="quick-switcher-person"
                  onMouseMove={() => setIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void choose(row)}
                >
                  <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={30} />
                  <span className="qs-text">
                    <span className="qs-title">Start a DM with @{u.username}</span>
                    <span className="qs-sub">{u.displayName}</span>
                  </span>
                  <span className="qs-action">New DM</span>
                </li>
              )
            }
            const avatar = convAvatar(row.conv, me.id)
            const unread = row.conv.unreadCount
            return (
              <li
                key={row.key}
                id={optionId(i)}
                role="option"
                aria-selected={selected}
                className={cls}
                data-testid="quick-switcher-item"
                data-conversation-id={row.conv.id}
                onMouseMove={() => setIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void choose(row)}
              >
                <Avatar name={avatar.name} color={avatar.color} url={avatar.url} size={30} />
                <span className="qs-text">
                  <span className="qs-title">{row.title}</span>
                  <span className="qs-sub">{row.sub}</span>
                </span>
                {unread > 0 && (
                  <span className="qs-unread" aria-label={`${unread} unread`}>
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
              </li>
            )
          })}
        </ul>

        {rows.length === 0 && (
          <p className="qs-empty" role="status">
            {q ? 'No matches. Type a full username to start a new DM.' : 'No conversations yet.'}
          </p>
        )}

        <div className="qs-foot" aria-hidden="true">
          <span>
            <kbd className="sc-kbd">Up</kbd>
            <kbd className="sc-kbd">Down</kbd> move
          </span>
          <span>
            <kbd className="sc-kbd">Enter</kbd> open
          </span>
          {busy && <span>Starting...</span>}
        </div>
      </div>
    </div>
  )
}
