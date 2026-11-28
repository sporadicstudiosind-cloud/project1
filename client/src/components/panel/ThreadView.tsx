import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { store } from '../../store'
import { useAppState } from '../../hooks'
import type { Message } from '../../types'
import { Avatar } from '../Avatar'
import { UserLink } from '../UserLink'
import { Skeleton } from '../../ui'
import { shortDate, uniqueBy } from './format'
import { jumpTo } from './panelActions'

const DEFAULT_MAX_REPLY = 4000

interface ThreadViewProps {
  conversationId: number
  messageId: number
  meId: number
}

function byId(a: Message, b: Message): number {
  return a.id - b.id
}

/** A message and its replies (messages whose reply_to_id is the parent). Replies arriving on the socket appear live. */
export function ThreadView({ conversationId, messageId, meId }: ThreadViewProps) {
  const state = useAppState()
  const MAX_REPLY = state.me?.limits?.messageMax ?? DEFAULT_MAX_REPLY
  const bucket = state.messages[conversationId]
  const [fetched, setFetched] = useState<Message[] | null>(null)
  const [fetchedParent, setFetchedParent] = useState<Message | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const listEndRef = useRef<HTMLDivElement>(null)

  // Replies and parent from the server, refetched when the thread changes.
  useEffect(() => {
    let cancelled = false
    setFetched(null)
    setFetchedParent(null)
    setError(null)
    api
      .replies(conversationId, messageId)
      .then((res) => {
        if (!cancelled) setFetched(res.messages)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, messageId])

  const loadedParent = bucket?.items.find((m) => m.id === messageId) ?? null
  const parent = loadedParent ?? fetchedParent

  // If the parent is not in the loaded transcript, find it in a window around it.
  useEffect(() => {
    if (loadedParent) return
    let cancelled = false
    api
      .aroundMessage(conversationId, messageId, 10)
      .then((res) => {
        if (!cancelled) setFetchedParent(res.messages.find((m) => m.id === messageId) ?? null)
      })
      .catch(() => {
        // The thread still shows its replies without the parent.
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, messageId, loadedParent])

  // Live replies come through the store (message:new lands in the loaded transcript).
  const liveReplies = useMemo(
    () => (bucket?.items ?? []).filter((m) => m.replyTo?.id === messageId),
    [bucket, messageId],
  )

  const replies = useMemo(
    () => uniqueBy([...(fetched ?? []), ...liveReplies].sort(byId), (m) => String(m.id)),
    [fetched, liveReplies],
  )

  const lastId = replies.at(-1)?.id
  useEffect(() => {
    listEndRef.current?.scrollIntoView({ block: 'end' })
  }, [lastId])

  const send = async () => {
    const body = draft.trim()
    if (!body || sending) return
    if (body.length > MAX_REPLY) {
      setSendError(`Replies are limited to ${MAX_REPLY} characters.`)
      return
    }
    setSending(true)
    setSendError(null)
    try {
      const { message } = await api.sendMessage(conversationId, { body, replyToId: messageId })
      store.dispatch({ type: 'messageArrived', message, myId: meId, countUnread: false })
      setFetched((prev) => uniqueBy([...(prev ?? []), message].sort(byId), (m) => String(m.id)))
      setDraft('')
      actions.markRead(conversationId, message.id)
    } catch (err) {
      setSendError(errorMessage(err))
    } finally {
      setSending(false)
    }
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  const parentAuthor = parent?.author
  const deleted = parent?.deleted

  return (
    <div className="thread-view" data-testid="thread-view">
      <div className="thread-parent">
        {parent ? (
          <>
            <div className="thread-parent-head">
              {parentAuthor && (
                <UserLink userId={parent.userId} name={parentAuthor.displayName} variant="avatar">
                  <Avatar name={parentAuthor.displayName} color={parentAuthor.avatarColor} url={parentAuthor.avatarUrl} size={28} />
                </UserLink>
              )}
              <UserLink userId={parent.userId} name={parent.author.displayName} className="thread-author" testid="thread-author">
                {parent.author.displayName}
              </UserLink>
              <span className="muted-text">{shortDate(parent.createdAt)}</span>
            </div>
            <div className="thread-parent-body">{deleted ? 'Message deleted' : parent.body || (parent.attachment ? `Attachment: ${parent.attachment.name}` : '')}</div>
            <button type="button" className="link-btn" onClick={() => void jumpTo(conversationId, messageId)}>
              Show in chat
            </button>
          </>
        ) : (
          <Skeleton h={48} />
        )}
      </div>

      <div className="thread-count muted-text" data-testid="thread-count">
        {fetched === null && !error
          ? 'Loading replies...'
          : `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`}
      </div>

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}

      <div className="thread-replies" role="log" aria-live="polite" aria-label="Replies" data-testid="thread-replies">
        {replies.map((r) => (
          <div key={r.id} className="thread-reply" data-testid="thread-reply">
            <UserLink userId={r.userId} name={r.author.displayName} variant="avatar" className="thread-reply-avatar">
              <Avatar name={r.author.displayName} color={r.author.avatarColor} url={r.author.avatarUrl} size={28} />
            </UserLink>
            <div className="thread-reply-text">
              <div className="thread-reply-head">
                <UserLink userId={r.userId} name={r.author.displayName} className="thread-author" testid="thread-author">
                  {r.author.displayName}
                </UserLink>
                <span className="muted-text">{shortDate(r.createdAt)}</span>
              </div>
              <div className="thread-reply-body">{r.deleted ? 'Message deleted' : r.body || (r.attachment ? `Attachment: ${r.attachment.name}` : '')}</div>
            </div>
          </div>
        ))}
        <div ref={listEndRef} />
      </div>

      <div className="thread-composer">
        {sendError && (
          <div className="form-error" role="alert" data-testid="thread-error">
            {sendError}
          </div>
        )}
        <textarea
          className="input"
          rows={2}
          data-testid="thread-input"
          aria-label="Reply in thread"
          placeholder="Reply in thread"
          value={draft}
          maxLength={MAX_REPLY + 1}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
        />
        <button
          type="button"
          className="btn primary small"
          data-testid="thread-send"
          disabled={sending || !draft.trim()}
          onClick={() => void send()}
        >
          {sending ? 'Sending...' : 'Reply'}
        </button>
      </div>
    </div>
  )
}
