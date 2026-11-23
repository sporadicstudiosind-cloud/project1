import { useEffect, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { convTitle } from '../conv'
import { formatListTime } from '../format'
import { useAppState } from '../hooks'
import type { Me, Message } from '../types'
import { Modal } from './Modal'

export function SearchModal({ me, onClose }: { me: Me; onClose: () => void }) {
  const state = useAppState()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Message[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setResults([])
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError(null)
      api
        .searchMessages(q)
        .then((r) => {
          if (!cancelled) setResults(r.results)
        })
        .catch((err) => {
          if (!cancelled) setError(errorMessage(err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query])

  const open = async (m: Message) => {
    if (!state.conversations[m.conversationId]) await actions.fetchConversation(m.conversationId)
    await actions.openConversation(m.conversationId)
    onClose()
  }

  return (
    <Modal title="Search messages" onClose={onClose}>
      <input
        className="input"
        data-testid="search-input"
        placeholder="Search across your conversations"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {error && <div className="form-error">{error}</div>}
      {!query.trim() && <p className="muted-text">Type to search every message you can see.</p>}
      {query.trim() && !loading && results.length === 0 && !error && <p className="muted-text">No messages found.</p>}
      {loading && <p className="muted-text">Searching...</p>}
      <div className="result-list">
        {results.map((m) => {
          const conv = state.conversations[m.conversationId]
          return (
            <div
              key={m.id}
              role="button"
              tabIndex={0}
              className="result-item search-result"
              data-testid="search-result"
              data-message-id={m.id}
              onClick={() => void open(m)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void open(m)
              }}
            >
              <div className="result-text">
                <div className="result-row">
                  <span className="result-name">{conv ? convTitle(conv, me.id) : 'Conversation'}</span>
                  <span className="conv-time">{formatListTime(m.createdAt)}</span>
                </div>
                <div className="muted-text">
                  {m.author.displayName}: <span className="snippet">{m.body.slice(0, 140)}</span>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
