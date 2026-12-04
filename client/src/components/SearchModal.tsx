import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { convTitle } from '../conv'
import { formatListTime } from '../format'
import { useAppState } from '../hooks'
import type { Me, Message } from '../types'
import { Modal } from './Modal'
import { UserLink } from './UserLink'
import './chat/scroll.css'

const SNIPPET_CHARS = 200

function queryTerms(query: string): string[] {
  return [...new Set(query.trim().split(/\s+/).filter(Boolean))]
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Wraps each query term found in text with <mark>. Returns React nodes only (no innerHTML), so message
 * content can never inject markup.
 */
export function highlightTerms(text: string, query: string): ReactNode[] {
  const terms = queryTerms(query).sort((a, b) => b.length - a.length)
  if (terms.length === 0) return [text]
  // One capture group: split() puts the matches at the odd indexes.
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi')
  return text.split(pattern).map((part, i) => (i % 2 === 1 ? <mark key={i} className="search-mark">{part}</mark> : part))
}

/** A short excerpt around the first matched term, so the match is visible in long messages. */
function snippetAround(body: string, query: string): string {
  if (body.length <= SNIPPET_CHARS) return body
  const lower = body.toLowerCase()
  const term = queryTerms(query)
    .map((t) => t.toLowerCase())
    .find((t) => lower.includes(t))
  const at = term ? lower.indexOf(term) : 0
  const start = Math.max(0, at - 60)
  const end = Math.min(body.length, start + SNIPPET_CHARS)
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`
}

const iso = (d: Date) => d.toISOString().slice(0, 10)
const SEARCH_FILTERS = [
  { id: 'from', label: 'From someone', token: 'from:@', hint: 'from:@username' },
  { id: 'image', label: 'Images', token: 'has:image', hint: 'Messages with a photo' },
  { id: 'gif', label: 'GIFs', token: 'has:gif', hint: 'Messages with a GIF' },
  { id: 'link', label: 'Links', token: 'has:link', hint: 'Messages with a link' },
  { id: 'file', label: 'Files', token: 'has:file', hint: 'Any attachment' },
  { id: 'voice', label: 'Voice', token: 'has:voice', hint: 'Voice messages' },
  { id: 'week', label: 'This week', token: `after:${iso(new Date(Date.now() - 8 * 86400000))}`, hint: 'Sent in the last 7 days' },
]

export function SearchModal({ me, onClose }: { me: Me; onClose: () => void }) {
  const state = useAppState()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Message[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const listId = useId()
  const optionId = (i: number) => `${listId}-opt-${i}`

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
          if (cancelled) return
          setResults(r.results)
          setActiveIndex(0)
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

  // Opens the conversation at the matched message (the chat scrolls to and highlights it).
  const open = async (m: Message) => {
    setOpenError(null)
    try {
      await actions.jumpTo(m.conversationId, m.id)
      onClose()
    } catch (err) {
      setOpenError(errorMessage(err))
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || results.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = Math.min(activeIndex + 1, results.length - 1)
      setActiveIndex(next)
      document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.max(activeIndex - 1, 0)
      setActiveIndex(next)
      document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const m = results[activeIndex]
      if (m) void open(m)
    }
  }

  const terms = query.trim()

  return (
    <Modal title="Search messages" onClose={onClose}>
      <input
        className="input"
        data-testid="search-input"
        placeholder="Search across your conversations"
        aria-label="Search messages"
        role="combobox"
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results.length > 0 ? optionId(activeIndex) : undefined}
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {error && <div className="form-error">{error}</div>}
      {openError && (
        <div className="form-error" role="alert">
          {openError}
        </div>
      )}
      <div className="search-filters" role="group" aria-label="Search filters">
        {SEARCH_FILTERS.map((f) => (
          <button key={f.token} type="button" className="search-filter" data-testid={`search-filter-${f.id}`} title={f.hint}
            onClick={() => setQuery((q) => (q.includes(f.token) ? q : `${q.trim()} ${f.token}`.trim() + (f.token.endsWith(':') ? '' : ' ')))}>
            {f.label}
          </button>
        ))}
      </div>
      {!terms && <p className="muted-text">Type to search every message you can see. Filters: from:@name, has:image, has:gif, has:link, has:file, has:voice, before:2026-12-01, after:2026-11-01, on:2026-12-03.</p>}
      {terms && !loading && results.length === 0 && !error && <p className="muted-text">No messages found.</p>}
      {loading && <p className="muted-text">Searching...</p>}
      {results.length > 0 && <p className="search-hint">Use the arrow keys to choose, Enter to open.</p>}
      <div className="result-list" role="listbox" id={listId} aria-label="Search results">
        {results.map((m, i) => {
          const conv = state.conversations[m.conversationId]
          const body = m.body || (m.attachment ? m.attachment.name : 'Attachment')
          const active = i === activeIndex
          return (
            <div
              key={m.id}
              id={optionId(i)}
              role="option"
              aria-selected={active}
              className={`result-item search-result${active ? ' selected' : ''}`}
              data-testid="search-result"
              data-message-id={m.id}
              onMouseEnter={() => setActiveIndex(i)}
              onClick={() => void open(m)}
            >
              <div className="result-text">
                <div className="result-row">
                  <span className="result-name">{conv ? convTitle(conv, me.id) : 'Conversation'}</span>
                  <time className="conv-time" dateTime={new Date(m.createdAt).toISOString()}>
                    {formatListTime(m.createdAt)}
                  </time>
                </div>
                <div className="muted-text search-result-body">
                  <UserLink userId={m.author.id ?? m.userId} name={m.author.displayName} className="search-result-author" testid="search-result-author">
                    {m.author.displayName}
                  </UserLink>
                  {': '}
                  <span className="snippet">{highlightTerms(snippetAround(body, terms), terms)}</span>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
