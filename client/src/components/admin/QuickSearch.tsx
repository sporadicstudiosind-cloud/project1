import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { adminApi } from '../../adminApi'
import type { AdminConversation, AdminUser, Me } from '../../types'
import { Avatar } from '../Avatar'
import { RoleBadge } from '../RoleBadge'
import { can } from './access'
import { isTypingOrModified } from './ux2/keyboard'

// Console-wide quick search (top bar): people by name or @handle (view_users) and conversations by name or member
// (view_conversations), with the existing list endpoints. Press / to focus. Renders nothing without either permission.

type Hit = { kind: 'user'; user: AdminUser } | { kind: 'conversation'; conv: AdminConversation }
const MAX_EACH = 6

const convTitle = (c: AdminConversation) =>
  c.name ?? (c.type === 'dm' ? c.members.map((m) => m.displayName).join(' & ') || 'Direct message' : 'Group chat')

export function QuickSearch({
  me,
  onOpenUser,
  onOpenConversation,
}: {
  me: Me
  onOpenUser?: (userId: number) => void
  onOpenConversation?: (conversationId: number) => void
}) {
  const users = can(me, 'view_users') && !!onOpenUser
  const convs = can(me, 'view_conversations') && !!onOpenConversation
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  // "/" focuses the search from anywhere in the console.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || isTypingOrModified(e) || e.defaultPrevented) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const term = q.trim().replace(/^@/, '')
    if (term.length < 2) {
      setHits(null)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      Promise.all([
        users ? adminApi.users(term, 'all', 1).then((r) => r.users.slice(0, MAX_EACH)).catch(() => []) : Promise.resolve([] as AdminUser[]),
        convs ? adminApi.conversations(term, 1).then((r) => r.conversations.slice(0, MAX_EACH)).catch(() => []) : Promise.resolve([] as AdminConversation[]),
      ]).then(([u, c]) => {
        if (!live) return
        setHits([...u.map((user): Hit => ({ kind: 'user', user })), ...c.map((conv): Hit => ({ kind: 'conversation', conv }))])
        setActive(0)
      })
    }, 220)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, users, convs])

  // Clicking elsewhere closes the results.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  if (!users && !convs) return null

  const choose = (hit: Hit) => {
    setOpen(false)
    setQ('')
    setHits(null)
    inputRef.current?.blur()
    if (hit.kind === 'user') onOpenUser?.(hit.user.id)
    else onOpenConversation?.(hit.conv.id)
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const list = hits ?? []
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive((a) => Math.min(a + 1, Math.max(0, list.length - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      const hit = list[active]
      if (hit) {
        e.preventDefault()
        choose(hit)
      }
    } else if (e.key === 'Escape') {
      // Escape clears the search first; it does not close the console.
      e.preventDefault()
      e.nativeEvent.preventDefault()
      if (q) setQ('')
      else inputRef.current?.blur()
      setOpen(false)
    }
  }

  const placeholder = users && convs ? 'Find a person or chat  ( / )' : users ? 'Find a person by name or @handle  ( / )' : 'Find a chat by name or member  ( / )'
  const showList = open && hits !== null
  const userHits = (hits ?? []).filter((h): h is Extract<Hit, { kind: 'user' }> => h.kind === 'user')
  const convHits = (hits ?? []).filter((h): h is Extract<Hit, { kind: 'conversation' }> => h.kind === 'conversation')
  const indexOf = (h: Hit) => (hits ?? []).indexOf(h)

  return (
    <div className="admin-qs" ref={wrapRef}>
      <input
        ref={inputRef}
        className="input admin-qs-input"
        type="search"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label="Quick search"
        aria-activedescendant={showList && hits?.length ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        data-testid="admin-quick-search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <div className="admin-qs-results" id={listId} role="listbox" aria-label="Search results" data-testid="admin-quick-results">
          {hits!.length === 0 && <p className="muted-text admin-qs-empty">No matches</p>}
          {userHits.length > 0 && <div className="admin-qs-label">People</div>}
          {userHits.map((h) => {
            const i = indexOf(h)
            return (
              <button
                key={`u${h.user.id}`}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`admin-qs-hit${i === active ? ' active' : ''}`}
                data-testid="admin-quick-user"
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(h)}
              >
                <Avatar name={h.user.displayName} color={h.user.avatarColor} url={h.user.avatarUrl} size={24} />
                <span className="admin-qs-main">
                  {h.user.displayName} <span className="muted-text">@{h.user.username}</span>
                </span>
                {h.user.role !== 'user' && <RoleBadge role={h.user.role} />}
                {h.user.bannedAt ? <span className="status-chip banned">Banned</span> : h.user.suspendedUntil && h.user.suspendedUntil > Date.now() ? <span className="status-chip suspended">Suspended</span> : null}
              </button>
            )
          })}
          {convHits.length > 0 && <div className="admin-qs-label">Chats</div>}
          {convHits.map((h) => {
            const i = indexOf(h)
            return (
              <button
                key={`c${h.conv.id}`}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`admin-qs-hit${i === active ? ' active' : ''}`}
                data-testid="admin-quick-conversation"
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(h)}
              >
                <span className="admin-qs-main">{convTitle(h.conv)}</span>
                <span className="muted-text">{h.conv.type === 'dm' ? 'DM' : `${h.conv.memberCount} members`}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
