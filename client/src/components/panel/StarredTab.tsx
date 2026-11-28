import { useEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../api'
import { convTitle } from '../../conv'
import { store } from '../../store'
import type { Message } from '../../types'
import { EmptyState, Skeleton, toast } from '../../ui'
import { Icon, IconButton } from '../Icon'
import { UserLink } from '../UserLink'
import { shortDate, uniqueBy } from './format'
import { jumpTo, setStarred } from './panelActions'

interface StarredTabProps {
  conversationId: number
  meId: number
}

/** Messages the viewer starred. Scope "This chat" filters the list; "All" shows every conversation. */
export function StarredTab({ conversationId, meId }: StarredTabProps) {
  const [allChats, setAllChats] = useState(false)
  const [items, setItems] = useState<Message[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const busyRef = useRef(false)
  // The API pages across all conversations, so "This chat" may need several pages to fill.
  const pagesRef = useRef(0)

  const loadPage = (before?: number) => {
    if (busyRef.current) return
    busyRef.current = true
    setLoading(true)
    setError(null)
    api
      .stars(before)
      .then((res) => {
        pagesRef.current += 1
        setItems((prev) => uniqueBy([...prev, ...res.messages], (m) => String(m.id)))
        setHasMore(res.hasMore)
      })
      .catch((err) => setError(errorMessage(err)))
      .finally(() => {
        busyRef.current = false
        setLoading(false)
        setLoaded(true)
      })
  }

  useEffect(() => {
    pagesRef.current = 0
    setItems([])
    setLoaded(false)
    loadPage()
    // loadPage is stable enough here: it only reads refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const visible = useMemo(
    () => (allChats ? items : items.filter((m) => m.conversationId === conversationId)),
    [allChats, items, conversationId],
  )

  // Keep fetching while "This chat" is short of rows, up to a few pages.
  useEffect(() => {
    if (allChats || loading || error || !hasMore || pagesRef.current >= 8) return
    if (visible.length >= 10) return
    const last = items.at(-1)
    if (last) loadPage(last.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allChats, visible.length, loading, error, hasMore, items])

  const unstar = async (m: Message) => {
    try {
      await setStarred(m, false)
      setItems((prev) => prev.filter((x) => x.id !== m.id))
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const titleFor = (m: Message): string => {
    const conv = store.getState().conversations[m.conversationId]
    return conv ? convTitle(conv, meId) : 'Conversation'
  }

  const showMore = hasMore && !loading && !error && (allChats || visible.length >= 10)

  return (
    <div className="starred-tab">
      <div className="sp-segmented" role="group" aria-label="Starred scope">
        <button
          type="button"
          className={!allChats ? 'on' : ''}
          aria-pressed={!allChats}
          data-testid="panel-starred-this-chat"
          onClick={() => setAllChats(false)}
        >
          This chat
        </button>
        <button
          type="button"
          className={allChats ? 'on' : ''}
          aria-pressed={allChats}
          data-testid="panel-starred-all"
          onClick={() => setAllChats(true)}
        >
          All starred
        </button>
      </div>

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}

      {!loaded && (
        <div className="sp-skeletons" aria-label="Loading">
          <Skeleton h={44} />
          <Skeleton h={44} />
        </div>
      )}

      {loaded && visible.length === 0 && !loading && !error && (
        <EmptyState
          title={allChats ? 'Nothing starred yet' : 'No starred messages here'}
          body="Star a message to keep it handy. Starred messages show up in this list."
        />
      )}

      {visible.length > 0 && (
        <ul className="star-list" data-testid="panel-starred-list">
          {visible.map((m) => (
            <li key={m.id} className="star-row" data-testid="panel-starred-item">
              {/* The row jumps to the message; the author's name opens their profile (see .stretch-host). */}
              <div className="star-jump stretch-host" title="Show in chat">
                <button
                  type="button"
                  className="stretch-hit"
                  aria-label={`Show in chat: message from ${m.author.displayName}`}
                  onClick={() => void jumpTo(m.conversationId, m.id)}
                />
                <span className="star-meta">
                  {allChats && <span>{titleFor(m)} · </span>}
                  <UserLink userId={m.author.id} name={m.author.displayName} testid="starred-author">
                    {m.author.displayName}
                  </UserLink>{' '}
                  · {shortDate(m.createdAt)}
                </span>
                <span className="star-body">
                  {m.deleted ? 'Message deleted' : m.body || (m.attachment ? `Attachment: ${m.attachment.name}` : '')}
                </span>
              </div>
              <IconButton label="Unstar message" testid="panel-unstar" onClick={() => void unstar(m)}>
                <Icon name="close" size={14} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      {loading && loaded && <div className="muted-text sp-center">Loading...</div>}
      {showMore && (
        <button type="button" className="btn ghost small sp-more" onClick={() => loadPage(items.at(-1)?.id)}>
          Load more
        </button>
      )}
    </div>
  )
}
