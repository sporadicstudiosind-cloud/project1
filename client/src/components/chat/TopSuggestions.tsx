import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '../../api'
import { fetchTopSuggestions } from '../../suggestionVotes'
import type { Conversation, Me, Message } from '../../types'
import { MessageItem } from '../MessageItem'
import './suggestions.css'

// ---- algo ---- Suggestion box "Top / New" sort and the server-ranked Top list (Wilson score lower bound).

export type SuggestionSort = 'new' | 'top'

/** "New / Top" segmented toggle shown above the Suggestion box. */
export function SuggestionSortBar({ value, onChange }: { value: SuggestionSort; onChange: (v: SuggestionSort) => void }) {
  return (
    <div className="suggestion-sort" role="radiogroup" aria-label="Sort suggestions" data-testid="suggestion-sort">
      {(['new', 'top'] as const).map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          className={`suggestion-sort-btn${value === v ? ' on' : ''}`}
          data-testid={`suggestion-sort-${v}`}
          onClick={() => onChange(v)}
        >
          {v === 'new' ? 'New' : 'Top'}
        </button>
      ))}
      <span className="suggestion-sort-hint">{value === 'top' ? 'Ranked by votes (confidence-adjusted)' : 'Newest at the bottom'}</span>
    </div>
  )
}

/** The Suggestion box ranked by the server (Wilson score lower bound), 20 per page. */
export function TopSuggestions({ conv, me }: { conv: Conversation; me: Me }) {
  const [items, setItems] = useState<Message[] | null>(null)
  const [page, setPage] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async (p: number) => {
    setLoading(true)
    setError(null)
    try {
      const r = await fetchTopSuggestions(conv.id, p)
      setItems((cur) => (p === 0 || !cur ? r.messages : [...cur, ...r.messages.filter((m) => !cur.some((x) => x.id === m.id))]))
      setHasMore(r.hasMore)
      setPage(p)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [conv.id])

  useEffect(() => {
    void load(0)
  }, [load])

  return (
    <div className="messages top-suggestions" role="feed" aria-label="Top suggestions" aria-busy={loading} tabIndex={0} data-testid="top-suggestions">
      {error && <div className="loading-more error-text">{error}</div>}
      {items === null && !error && <div className="loading-more">Loading top suggestions…</div>}
      {items && items.length === 0 && <div className="loading-more">No suggestions yet.</div>}
      {items?.map((m, i) => (
        <div key={m.id} className="top-suggestion" data-testid="top-suggestion" data-message-id={m.id}>
          <span className="top-rank" aria-label={`Rank ${i + 1}`}>#{i + 1}</span>
          <div className="top-suggestion-body">
            <MessageItem msg={m} first me={me} conv={conv} onReply={() => {}} />
          </div>
        </div>
      ))}
      {hasMore && (
        <button type="button" className="btn small top-more" disabled={loading} onClick={() => void load(page + 1)}>
          {loading ? 'Loading…' : 'Show more'}
        </button>
      )}
      <button type="button" className="btn small ghost top-refresh" disabled={loading} onClick={() => void load(0)}>
        Refresh ranking
      </button>
    </div>
  )
}
