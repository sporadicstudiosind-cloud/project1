import { useState } from 'react'
import { announceApi, type AnnouncementItem, type AnnouncementReply } from '../../announce'
import { errorMessage } from '../../api'
import { RichText } from './richText'

const REPLY_MAX = 1000

export function when(ts: number): string {
  return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

interface CardProps {
  item: AnnouncementItem
  /** Staff with broadcast: delete, and the Replies list with names. */
  canBroadcast: boolean
  onChange: (next: AnnouncementItem) => void
  onDelete?: (id: number) => void
  /** Off in the admin list, where staff manage posts rather than answer them. */
  showReplyBox?: boolean
}

/** One announcement: title, author and time, the body, the reply box when it asks for one, and staff's reply list. */
export function AnnounceCard({ item, canBroadcast, onChange, onDelete, showReplyBox = true }: CardProps) {
  const [draft, setDraft] = useState(item.myReply?.body ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [replies, setReplies] = useState<AnnouncementReply[] | null>(null)
  const [repliesError, setRepliesError] = useState<string | null>(null)

  const send = async () => {
    const text = draft.trim()
    if (!text || busy) return
    setBusy(true)
    setError(null)
    try {
      if (item.myReply) {
        await announceApi.editReply(item.id, text)
        onChange({ ...item, myReply: { body: text, createdAt: item.myReply.createdAt } })
      } else {
        const res = await announceApi.reply(item.id, text)
        onChange({ ...item, myReply: res.reply, ...(typeof item.replyCount === 'number' ? { replyCount: item.replyCount + 1 } : {}) })
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const toggleReplies = async () => {
    const next = !open
    setOpen(next)
    if (!next || replies) return
    setRepliesError(null)
    try {
      setReplies((await announceApi.replies(item.id)).replies)
    } catch (err) {
      setRepliesError(errorMessage(err))
    }
  }

  return (
    <article className="announce-card" data-testid="announce-card" data-id={item.id}>
      <header className="announce-head">
        <h3 className="announce-title">{item.title}</h3>
        <div className="announce-meta muted-text">
          {item.author ? item.author.name : 'Staff'} · {when(item.createdAt)}
        </div>
      </header>
      {item.body && <RichText text={item.body} />}

      {item.askReply && showReplyBox && (
        <div className="announce-reply">
          <label className="announce-reply-label">
            <span>{item.replyPrompt ?? 'Reply'}</span>
            <textarea
              className="input"
              rows={2}
              maxLength={REPLY_MAX}
              value={draft}
              data-testid="announce-reply-input"
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="announce-actions">
            <button type="button" className="btn primary" data-testid="announce-reply-send" disabled={busy || !draft.trim()} onClick={send}>
              {item.myReply ? 'Save reply' : 'Send reply'}
            </button>
            {item.myReply && <span className="muted-text">Replied. You can edit it.</span>}
          </div>
        </div>
      )}

      {canBroadcast && (
        <div className="announce-staff">
          <button type="button" className="link-btn" data-testid="announce-replies-toggle" aria-expanded={open} onClick={toggleReplies}>
            Replies ({item.replyCount ?? 0})
          </button>
          {open && (
            <div className="announce-replies" data-testid="announce-replies">
              {repliesError && <div className="form-error">{repliesError}</div>}
              {!replies && !repliesError && <span className="muted-text">Loading...</span>}
              {replies?.length === 0 && <span className="muted-text">No replies yet.</span>}
              {replies?.map((r) => (
                <div key={r.user.id} className="announce-reply-row">
                  <strong>{r.user.name}</strong> <span className="muted-text">@{r.user.username}</span>
                  <RichText text={r.body} />
                </div>
              ))}
            </div>
          )}
          {onDelete && (
            <button type="button" className="link-btn danger" data-testid="announce-delete" onClick={() => onDelete(item.id)}>
              Delete
            </button>
          )}
        </div>
      )}
    </article>
  )
}
