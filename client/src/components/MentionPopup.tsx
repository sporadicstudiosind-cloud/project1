import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react'
import { api } from '../api'
import { useAppState } from '../hooks'
import { memberName } from '../conv'
import type { Conversation, Me, PublicUser } from '../types'
import { Avatar } from './Avatar'
import './features.css'

const MAX_SUGGESTIONS = 8

export interface MentionCandidate {
  key: string
  username: string
  label: string
  sub: string
  avatar: { name: string; color: string; url: string | null } | null
}

/** Finds an in-progress "@partial" token that ends at the caret. */
export function findMentionToken(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const m = /(^|\s)@([A-Za-z0-9_]{0,24})$/.exec(before)
  if (!m) return null
  return { start: caret - m[2].length - 1, query: m[2] }
}

/** Members (and @everyone in groups) whose username or display name starts with the query. */
export function mentionCandidates(conv: Conversation | undefined, me: Me, query: string): MentionCandidate[] {
  if (!conv) return []
  const q = query.toLowerCase()
  const out: MentionCandidate[] = []
  if (conv.type === 'group' && (!conv.isGlobal || conv.members.length > 0)) out.push(...broadcastCandidates(q, 'group'))
  for (const m of conv.members) {
    if (m.id === me.id) continue
    if (!m.username.toLowerCase().startsWith(q) && !m.displayName.toLowerCase().startsWith(q) && !(m.nickname ?? '').toLowerCase().startsWith(q)) continue
    out.push({
      key: `u-${m.id}`,
      username: m.username,
      label: memberName(m),
      sub: `@${m.username}${m.nickname ? ` · ${m.displayName}` : ''}`,
      avatar: { name: memberName(m), color: m.avatarColor, url: m.avatarUrl },
    })
  }
  return out.slice(0, MAX_SUGGESTIONS)
}

interface MentionPopupProps {
  items: MentionCandidate[]
  activeIndex: number
  onPick: (c: MentionCandidate) => void
  onHover: (index: number) => void
}

export function MentionPopup({ items, activeIndex, onPick, onHover }: MentionPopupProps) {
  return (
    <div className="mention-popup" role="listbox" aria-label="Mention someone">
      {items.map((c, i) => (
        <button
          key={c.key}
          id={`mention-option-${i}`}
          type="button"
          role="option"
          aria-selected={i === activeIndex}
          data-testid="mention-suggestion"
          data-username={c.username}
          className={`mention-option${i === activeIndex ? ' active' : ''}`}
          // mousedown keeps focus in the textarea; the click would blur it.
          onMouseDown={(e) => {
            e.preventDefault()
            onPick(c)
          }}
          onMouseEnter={() => onHover(i)}
        >
          {c.avatar ? (
            <Avatar name={c.avatar.name} color={c.avatar.color} url={c.avatar.url} size={24} />
          ) : (
            <span className="mention-everyone" aria-hidden="true">@</span>
          )}
          <span className="mention-name">{c.label}</span>
          <span className="mention-sub">{c.sub}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * @mention autocomplete for the composer textarea. The composer forwards text changes and key presses;
 * `popup` is rendered above the input while suggestions are open.
 *
 * Caret placement: pick() writes the target caret into `caretRef` and changes the text. The composer applies
 * it in a layout effect after React has committed the new value, so keys typed right after a pick land at
 * the caret and are never reordered (no timers involved).
 */
const searchCache = new Map<string, PublicUser[]>()
const STAFF_ROLES = new Set(['owner', 'admin', 'mod', 'trial'])

/** @everyone / @online rows. In site-wide channels only staff can use them (the server enforces the same). */
function broadcastCandidates(q: string, where: 'group' | 'site'): MentionCandidate[] {
  const out: MentionCandidate[] = []
  if ('everyone'.startsWith(q)) out.push({ key: 'everyone', username: 'everyone', label: '@everyone', sub: where === 'site' ? 'Notify everyone in this channel (staff only)' : 'Notify everyone in this group', avatar: null })
  if ('online'.startsWith(q)) out.push({ key: 'online', username: 'online', label: '@online', sub: where === 'site' ? 'Notify everyone online right now (staff only)' : 'Notify members who are online now', avatar: null })
  return out
}

/** Newest-first unique authors of the loaded messages. */
function recentAuthors(items: { author?: PublicUser; kind?: string }[]): PublicUser[] {
  const seen = new Set<number>(); const out: PublicUser[] = []
  for (let i = items.length - 1; i >= 0 && out.length < 40; i--) {
    const a = items[i].author
    if (!a || items[i].kind === 'system' || seen.has(a.id)) continue
    seen.add(a.id); out.push(a)
  }
  return out
}

function globalCandidates(recent: PublicUser[], searched: PublicUser[], me: Me, query: string): MentionCandidate[] {
  const q = query.toLowerCase()
  const seen = new Set<number>([me.id]); const out: MentionCandidate[] = STAFF_ROLES.has(String(me.role)) ? broadcastCandidates(q, 'site') : []
  const add = (u: PublicUser) => {
    if (seen.has(u.id) || !u.username) return
    if (q && !u.username.toLowerCase().includes(q) && !u.displayName.toLowerCase().includes(q)) return
    seen.add(u.id)
    out.push({ key: `u-${u.id}`, username: u.username, label: u.displayName || u.username, sub: `@${u.username}`, avatar: { name: u.displayName || u.username, color: u.avatarColor, url: u.avatarUrl } })
  }
  recent.forEach(add); searched.forEach(add)
  return out.slice(0, MAX_SUGGESTIONS)
}

export function useMentionAutocomplete(
  conversationId: number,
  taRef: RefObject<HTMLTextAreaElement | null>,
  setText: (text: string) => void,
  caretRef: { current: [number, number] | null },
) {
  const state = useAppState()
  const conv = state.conversations[conversationId]
  const me = state.me
  const [token, setToken] = useState<{ start: number; query: string } | null>(null)
  const [index, setIndex] = useState(0)

  // Site-wide channels (#general) ship no member list (it would be everyone), so suggest the people who spoke recently
  // in the loaded messages, then ask the server's user search as you type (debounced, cached per query).
  const global = !!conv?.isGlobal && conv.members.length === 0 // staff channels do carry one
  const [found, setFound] = useState<{ q: string; users: PublicUser[] }>({ q: '', users: [] })
  const q = token?.query ?? null
  useEffect(() => {
    if (!global || q === null || q.length < 1) return
    const hit = searchCache.get(q.toLowerCase())
    if (hit) { setFound({ q, users: hit }); return }
    const t = window.setTimeout(() => {
      api.searchUsers(q).then((r) => { searchCache.set(q.toLowerCase(), r.users); setFound({ q, users: r.users }) }, () => undefined)
    }, 180)
    return () => window.clearTimeout(t)
  }, [global, q])
  const recent = global ? recentAuthors(state.messages[conversationId]?.items ?? []) : []
  const items = token && me
    ? (global ? globalCandidates(recent, found.q.toLowerCase().startsWith(token.query.toLowerCase()) || token.query.toLowerCase().startsWith(found.q.toLowerCase()) ? found.users : [], me, token.query) : mentionCandidates(conv, me, token.query))
    : []
  const open = items.length > 0
  const activeIndex = Math.min(index, Math.max(items.length - 1, 0))

  const onTextChange = (el: HTMLTextAreaElement) => {
    setToken(findMentionToken(el.value, el.selectionStart ?? el.value.length))
    setIndex(0)
  }

  const pick = (c: MentionCandidate) => {
    const el = taRef.current
    if (!el || !token) return
    const caret = el.selectionStart ?? el.value.length
    const insert = `@${c.username} `
    const next = el.value.slice(0, token.start) + insert + el.value.slice(caret)
    const pos = token.start + insert.length
    caretRef.current = [pos, pos]
    setText(next)
    setToken(null)
  }

  /** Returns true when the key was consumed by the popup (so the composer must not send or add a newline). */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex((activeIndex + 1) % items.length)
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex((activeIndex - 1 + items.length) % items.length)
      return true
    }
    if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === 'Tab') {
      e.preventDefault()
      pick(items[activeIndex])
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      setToken(null)
      return true
    }
    return false
  }

  const popup = open ? (
    <MentionPopup items={items} activeIndex={activeIndex} onPick={pick} onHover={setIndex} />
  ) : null

  return { onTextChange, onKeyDown, popup, activeDescendant: open ? `mention-option-${activeIndex}` : undefined }
}
