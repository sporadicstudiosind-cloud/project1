import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../api'
import { actions } from '../../actions'
import { isPhone, useBackLayer } from '../../backstack'
import { useAppState } from '../../hooks'
import { useEscape } from '../../ui/overlays'
import type { Conversation, Me, Message } from '../../types'
import { Button, Icon, IconButton } from '../../ds'
import { MessageRow } from './MessageRow'
import { buildUnits, positionOf, useRowWidth } from './units'

const calm = () => !!document.querySelector('[data-motion="lite"]') || document.documentElement.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches
/** Something opened on top (menu, picker, dialog) takes Escape and outside taps first. */
const covered = () => !!document.querySelector('.ds-popover, .ds-overlay, .nx-menu-scrim, .nx-floatmenu, .ui-menu, .modal-backdrop, .lightbox-backdrop, .nx-plus-menu, .sw-backdrop')

interface Props {
  conv: Conversation
  me: Me
  messageId: number
  /** The original, when the chat already has it. */
  seed?: Message
  onClose: () => void
  /** Reply pressed on a message in here: the message box already answers this thread, so only focus it. */
  onReply: () => void
}

/**
 * Replies the iMessage way: the chat stays where it is and blurs, and only this conversation inside the conversation is
 * left on top, as real message bubbles joined by a line. The chat's own message box answers it. Tap outside to go back.
 */
export function RepliesView({ conv, me, messageId, seed, onClose, onReply }: Props) {
  const bucket = useAppState().messages[conv.id]
  const loaded = bucket?.items.find((m) => m.id === messageId) ?? seed
  const [found, setFound] = useState<Message | null>(null)
  const [fetched, setFetched] = useState<Message[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const parent = loaded ?? found
  const missing = !loaded
  // A message nobody has answered yet has nothing to fetch.
  const [quiet] = useState(() => !!loaded && !loaded.replyCount)
  const listRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  useRowWidth(innerRef)
  useEscape(() => { if (!covered()) onClose() })
  useBackLayer(true, onClose)

  useEffect(() => {
    if (quiet) return
    let live = true
    api.replies(conv.id, messageId).then((r) => live && setFetched(r.messages), (e) => live && setError(errorMessage(e)))
    return () => { live = false }
  }, [conv.id, messageId, quiet])
  useEffect(() => {
    if (!missing) return
    let live = true
    api.aroundMessage(conv.id, messageId, 3).then((r) => {
      if (!live) return
      const m = r.messages.find((x) => x.id === messageId)
      if (m) setFound(m); else setError('That message is no longer available.')
    }, () => live && setError('That message is no longer available.'))
    return () => { live = false }
  }, [conv.id, messageId, missing])

  // What the server sent, with the chat's own copies winning (live edits, reactions, sends, new arrivals).
  const replies = useMemo(() => {
    const map = new Map<number, Message>()
    for (const m of fetched ?? []) map.set(m.id, m)
    for (const m of bucket?.items ?? []) if (m.replyTo?.id === messageId) map.set(m.id, m)
    return [...map.values()].filter((m) => !m.deleted).sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
  }, [fetched, bucket, messageId])
  const waiting = !quiet && fetched === null && !error
  const count = waiting ? Math.max(parent?.replyCount ?? 0, replies.length) : replies.length
  const units = useMemo(() => buildUnits(parent ? [parent, ...replies] : replies, null, 0, messageId), [parent, replies, messageId])

  // Newest at the bottom, right above the message box.
  const lastId = replies.at(-1)?.id
  useLayoutEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight }, [lastId, fetched, !parent])

  // The original glides from its place in the chat to its place here.
  const glided = useRef(false)
  useLayoutEffect(() => {
    if (glided.current || !parent) return
    glided.current = true
    if (calm()) return
    const chat = listRef.current?.closest('.nx-stage')?.querySelector(':scope > .nx-list')
    const from = chat?.querySelector(`[data-message-id="${messageId}"] .ds-bubble`)?.getBoundingClientRect()
    const to = innerRef.current?.querySelector<HTMLElement>('[data-testid="replies-parent"]')
    const at = to?.querySelector('.ds-bubble')?.getBoundingClientRect()
    if (!from || !at || !to || from.bottom < 0 || from.top > window.innerHeight) return
    to.animate([{ transform: `translate(${from.left - at.left}px, ${from.top - at.top}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2, .9, .25, 1)' })
  }, [parent, messageId])

  const showInChat = () => { onClose(); actions.jumpTo(conv.id, messageId).catch(() => setError('That message is no longer available.')) }
  const [opened] = useState(() => Date.now())

  return (
    <div className="nx-thread" role="region" aria-label="Replies" data-testid="replies-sheet"
      onClick={(e) => {
        const t = e.target as Element
        if (!e.currentTarget.contains(t) || t.closest('.nx-col, .nx-gutter button, .nx-actions, .nx-thread-bar') || covered() || getSelection()?.toString()) return
        onClose()
      }}>
      <div className="nx-thread-bar">
        <strong data-testid="replies-count">{count ? `${count} ${count === 1 ? 'Reply' : 'Replies'}` : 'Reply'}</strong>
        <Button size="sm" variant="ghost" data-testid="replies-show-in-chat" onClick={showInChat}>Show in chat</Button>
        <IconButton label="Back to the chat" size="sm" data-testid="replies-close" onClick={onClose}><Icon name="close" size={16} /></IconButton>
      </div>
      <div className="nx-thread-list" ref={listRef} data-list="" tabIndex={-1}>
        <div className="nx-thread-inner" ref={innerRef} role="log" aria-live="polite">
          {error && !parent && <p className="nx-system" role="alert">{error}</p>}
          {!error && !parent && <p className="nx-system" role="status">Loading…</p>}
          {units.map((u) => u.kind === 'day' ? <div key={u.key} className="nx-day"><span>{u.label}</span></div> : u.kind === 'cluster' ? (
            <div key={u.key} className="nx-cluster" data-testid={u.msgs[0].id === messageId ? 'replies-parent' : undefined}>
              <div className="nx-stack">
                {u.msgs.map((m, i) => {
                  const row = (
                    <MessageRow msg={m} first={i === 0} position={positionOf(i, u.msgs.length)} me={me} conv={conv} onReply={onReply} inThread
                      trail={i === 0 && m.id !== messageId ? 'line' : undefined} live={m.id < 0 || (m.createdAt > opened && !isPhone())} />
                  )
                  const key = m.clientId ?? m.id
                  return m.id === messageId ? <div key={key}>{row}</div> : <div key={key} data-testid="replies-item">{row}</div>
                })}
              </div>
            </div>
          ) : null)}
          {waiting && <p className="nx-system" role="status">Loading replies…</p>}
          {error && parent && <p className="nx-system" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  )
}
