import { useEffect, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { convTitle, nameIn } from '../conv'
import { formatListTime } from '../format'
import { useAppState } from '../hooks'
import { store } from '../store'
import type { Bookmark, Me, Message } from '../types'
import { toast } from '../ui'
import { Icon, IconButton } from './Icon'
import { Modal } from './Modal'
import './chat/scroll.css'
import './saved.css'

const SNIPPET_CHARS = 140

function snippet(m: Message): string {
  const text = m.body.trim() || (m.poll ? `Poll: ${m.poll.question}` : m.attachment ? m.attachment.name : 'Attachment')
  return text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)}…` : text
}

/**
 * "Saved": the messages the viewer bookmarked, newest-saved first. Private to the viewer. The server leaves out
 * messages they can no longer see (left the chat, deleted). Clicking a row opens the chat at the message.
 */
export function SavedDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const state = useAppState()
  const [rows, setRows] = useState<Bookmark[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .bookmarks()
      .then((res) => {
        if (cancelled) return
        setRows(res.bookmarks)
        setHasMore(res.hasMore)
      })
      .catch((err) => !cancelled && setError(errorMessage(err)))
    return () => {
      cancelled = true
    }
  }, [])

  const loadMore = async () => {
    const last = rows?.at(-1)
    if (!last || loadingMore) return
    setLoadingMore(true)
    try {
      const res = await api.bookmarks({ before: last.savedAt, beforeId: last.message.id })
      setRows((prev) => [...(prev ?? []), ...res.bookmarks.filter((b) => !prev?.some((p) => p.message.id === b.message.id))])
      setHasMore(res.hasMore)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setLoadingMore(false)
    }
  }

  const open = async (m: Message) => {
    try {
      await actions.jumpTo(m.conversationId, m.id)
      onClose()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const unsave = async (m: Message) => {
    try {
      await api.bookmark(m.id, false)
    } catch (err) {
      toast.error(errorMessage(err))
      return
    }
    setRows((prev) => prev?.filter((b) => b.message.id !== m.id) ?? prev)
    const loaded = store.getState().messages[m.conversationId]?.items.find((x) => x.id === m.id)
    if (loaded) store.dispatch({ type: 'messageUpdated', message: { ...loaded, bookmarked: false } })
  }

  return (
    <Modal title="Saved" onClose={onClose}>
      <div className="saved-dialog" data-testid="saved-dialog">
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        {rows === null && !error && <p className="muted-text">Loading saved messages…</p>}
        {rows !== null && rows.length === 0 && (
          <div className="saved-empty" data-testid="saved-empty">
            <Icon name="bookmark" size={28} />
            <p className="saved-empty-title">Nothing saved yet</p>
            <p className="muted-text">Choose Save in a message’s menu to keep it here. Only you can see your saved messages.</p>
          </div>
        )}
        {rows !== null && rows.length > 0 && (
          <ul className="saved-list" data-testid="saved-list">
            {rows.map(({ message: m, savedAt }) => {
              const conv = state.conversations[m.conversationId]
              const author = m.userId === me.id ? 'You' : conv ? nameIn(conv, m.userId, m.author.displayName) : m.author.displayName
              return (
                <li key={m.id} className="saved-row" data-testid="saved-item" data-message-id={m.id}>
                  <button type="button" className="saved-open" onClick={() => void open(m)} title="Show in chat">
                    <span className="saved-top">
                      <span className="saved-conv" data-testid="saved-conv">
                        {conv ? convTitle(conv, me.id) : 'Conversation'}
                      </span>
                      <time className="saved-time" dateTime={new Date(m.createdAt).toISOString()} title={`Saved ${new Date(savedAt).toLocaleString()}`}>
                        {formatListTime(m.createdAt)}
                      </time>
                    </span>
                    <span className="saved-snippet">
                      <span className="saved-author" data-testid="saved-author">
                        {author}
                      </span>
                      {': '}
                      <span data-testid="saved-snippet">{snippet(m)}</span>
                    </span>
                  </button>
                  <IconButton label="Remove from Saved" testid="saved-remove" onClick={() => void unsave(m)}>
                    <Icon name="bookmark-filled" size={16} />
                  </IconButton>
                </li>
              )
            })}
          </ul>
        )}
        {hasMore && (
          <button type="button" className="btn small saved-more" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        )}
      </div>
    </Modal>
  )
}
