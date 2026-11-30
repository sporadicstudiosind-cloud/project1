import { createPortal } from 'react-dom'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { nameIn } from '../../conv'
import { formatListTime, formatTime } from '../../format'
import { useAppState } from '../../hooks'
import { renderMarkdown } from '../../markdown'
import type { Conversation, Me, Message } from '../../types'
import { toast } from '../../ui'
import { useFocusTrap } from '../../ui/focus'
import { useEscape } from '../../ui/overlays'
import { Avatar } from '../Avatar'
import { Icon, IconButton } from '../Icon'
import { jumpTo } from '../panel/panelActions'
import './replies.css'

const OPEN_REPLIES_EVENT = 'sillychat:open-replies'
const DEFAULT_MAX_BODY = 4000

interface OpenRepliesDetail {
  conversationId: number
  messageId: number
}

/** Opens the replies sheet for a message ("N Replies" link, message menu). RepliesSheetHost (in ChatView) listens. */
export function openReplies(conversationId: number, messageId: number): void {
  window.dispatchEvent(new CustomEvent<OpenRepliesDetail>(OPEN_REPLIES_EVENT, { detail: { conversationId, messageId } }))
}

/** Mounted once per open chat: shows the replies sheet when asked, and closes it when the chat changes. */
export function RepliesSheetHost({ conv, me }: { conv: Conversation; me: Me }) {
  const [messageId, setMessageId] = useState<number | null>(null)
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<OpenRepliesDetail>).detail
      if (d?.conversationId === conv.id) setMessageId(d.messageId)
    }
    window.addEventListener(OPEN_REPLIES_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_REPLIES_EVENT, onOpen)
  }, [conv.id])
  useEffect(() => setMessageId(null), [conv.id])
  if (messageId === null) return null
  return <RepliesSheet key={messageId} conv={conv} me={me} messageId={messageId} onClose={() => setMessageId(null)} />
}

function byTime(a: Message, b: Message): number {
  // Optimistic sends (negative ids) sort by time with everything else.
  return a.createdAt - b.createdAt || a.id - b.id
}

function bodyOf(m: Message, me: Me, conv: Conversation) {
  if (m.deleted) return <em>Message deleted</em>
  if (m.moderation?.hidden && !m.body && !m.attachment) return <em>Message hidden by moderation</em>
  return (
    <>
      {m.body && <div className="rs-text">{m.command === 'shrug' ? m.body : renderMarkdown(m.body, me.username, conv.id)}</div>}
      {m.attachment &&
        (m.attachment.type.startsWith('image/') ? (
          <img className="rs-image" src={m.attachment.url} alt={m.attachment.name} loading="lazy" />
        ) : (
          <a className="rs-file" href={m.attachment.url} target="_blank" rel="noreferrer">
            <Icon name="paperclip" size={14} /> {m.attachment.name}
          </a>
        ))}
      {m.poll && <div className="rs-text">📊 {m.poll.question}</div>}
    </>
  )
}

/**
 * iMessage-style replies: the original message on top, then every reply to it in order, and a composer that replies
 * to the original. Replies also stay in the main chat; new ones (from anyone) show up here live through the store.
 */
export function RepliesSheet({ conv, me, messageId, onClose }: { conv: Conversation; me: Me; messageId: number; onClose: () => void }) {
  const state = useAppState()
  const bucket = state.messages[conv.id]
  const maxBody = state.me?.limits?.messageMax ?? DEFAULT_MAX_BODY
  const [fetched, setFetched] = useState<Message[] | null>(null)
  const [fetchedParent, setFetchedParent] = useState<Message | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const sheetRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const titleId = useId()
  useFocusTrap(sheetRef, true)
  useEscape(onClose)

  useEffect(() => {
    let cancelled = false
    api
      .replies(conv.id, messageId)
      .then((res) => !cancelled && setFetched(res.messages))
      .catch((err) => !cancelled && setError(errorMessage(err)))
    return () => {
      cancelled = true
    }
  }, [conv.id, messageId])

  const loadedParent = bucket?.items.find((m) => m.id === messageId) ?? null
  const parent = loadedParent ?? fetchedParent
  useEffect(() => {
    if (loadedParent) return
    let cancelled = false
    api
      .aroundMessage(conv.id, messageId, 3)
      .then((res) => !cancelled && setFetchedParent(res.messages.find((m) => m.id === messageId) ?? null))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [conv.id, messageId, loadedParent])

  // Fetched replies, with the store's copy winning (live edits, deletes, reactions) plus live arrivals and own sends.
  const replies = useMemo(() => {
    const map = new Map<number, Message>()
    for (const m of fetched ?? []) map.set(m.id, m)
    for (const m of bucket?.items ?? []) if (m.replyTo?.id === messageId) map.set(m.id, m)
    return [...map.values()].filter((m) => !m.deleted).sort(byTime)
  }, [fetched, bucket, messageId])

  const count = fetched === null && !error ? (parent?.replyCount ?? 0) : replies.length
  const lastKey = replies.at(-1)?.id
  useLayoutEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lastKey, fetched])

  // Grow the textarea with its content (up to the CSS max-height).
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])

  const send = () => {
    const body = draft.trim()
    if (!body) return
    if (body.length > maxBody) {
      toast.error(`Messages are limited to ${maxBody} characters.`)
      return
    }
    setDraft('')
    actions.sendMessage(conv.id, { body, replyToId: messageId }).catch((err) => {
      setDraft((d) => d || body)
      toast.error(errorMessage(err))
    })
    inputRef.current?.focus()
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  const nameOf = (m: Message) => (m.userId === me.id ? 'You' : nameIn(conv, m.userId, m.author.displayName))
  const showInChat = () => {
    onClose()
    void jumpTo(conv.id, messageId)
  }

  return createPortal(
    <div
      className="rs-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={sheetRef} className="rs-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid="replies-sheet">
        <header className="rs-head">
          <span className="rs-head-spacer" aria-hidden="true" />
          <h2 id={titleId} className="rs-title" data-testid="replies-count">
            {count} {count === 1 ? 'Reply' : 'Replies'}
          </h2>
          <IconButton label="Close" testid="replies-close" onClick={onClose}>
            <Icon name="close" />
          </IconButton>
        </header>

        <div ref={listRef} className="rs-scroll" role="log" aria-live="polite" aria-label="Replies">
          <div className="rs-parent" data-testid="replies-parent">
            {parent ? (
              <>
                <div className="rs-meta">
                  <span className="rs-name">{nameOf(parent)}</span>
                  <time dateTime={new Date(parent.createdAt).toISOString()}>{formatListTime(parent.createdAt)}</time>
                </div>
                <div className={`rs-bubble rs-parent-bubble${parent.userId === me.id ? ' mine' : ''}`}>{bodyOf(parent, me, conv)}</div>
                <button type="button" className="rs-link" onClick={showInChat} data-testid="replies-show-in-chat">
                  Show in chat
                </button>
              </>
            ) : (
              <div className="rs-loading">Loading message…</div>
            )}
          </div>

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          {fetched === null && !error && <div className="rs-loading">Loading replies…</div>}
          {fetched !== null && replies.length === 0 && <div className="rs-loading">No replies yet. Be the first.</div>}

          <ol className="rs-list">
            {replies.map((r, i) => {
              const mine = r.userId === me.id
              const prev = replies[i - 1]
              const startsRun = !prev || prev.userId !== r.userId || r.createdAt - prev.createdAt > 5 * 60_000
              return (
                <li
                  key={r.clientId ?? r.id}
                  className={`rs-row${mine ? ' mine' : ''}${startsRun ? ' run-start' : ''}`}
                  data-testid="replies-item"
                  data-message-id={r.id}
                >
                  {!mine && (
                    <span className="rs-avatar" aria-hidden="true">
                      {startsRun && <Avatar name={r.author.displayName} color={r.author.avatarColor} url={r.author.avatarUrl} size={26} />}
                    </span>
                  )}
                  <div className="rs-col">
                    {startsRun && (
                      <div className="rs-meta">
                        {!mine && <span className="rs-name">{nameOf(r)}</span>}
                        <time dateTime={new Date(r.createdAt).toISOString()}>{formatTime(r.createdAt)}</time>
                      </div>
                    )}
                    <div className={`rs-bubble${mine ? ' mine' : ''}${r.pending ? ' pending' : ''}${r.failed ? ' failed' : ''}`}>
                      {bodyOf(r, me, conv)}
                    </div>
                    {r.failed && <div className="rs-failed">Not sent</div>}
                  </div>
                </li>
              )
            })}
          </ol>
        </div>

        <div className="rs-composer">
          <textarea
            ref={inputRef}
            className="rs-input"
            rows={1}
            data-testid="replies-input"
            aria-label="Reply"
            placeholder="Reply"
            data-autofocus
            value={draft}
            maxLength={maxBody + 1}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
          />
          <button
            type="button"
            className="rs-send"
            aria-label="Send reply"
            data-testid="replies-send"
            disabled={!draft.trim()}
            onClick={send}
          >
            <Icon name="send" size={16} />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
