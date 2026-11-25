import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { gifApi, type Gif } from '../../gifApi'
import { Icon } from '../Icon'
import './gif.css'

const DEBOUNCE_MS = 300
const MAX_QUERY = 50

interface Props {
  /** Called with the picked GIF; the caller sends it as a message attachment. */
  onPick: (gif: Gif) => void
  onClose: () => void
}

/** Search-and-pick panel for KLIPY GIFs. Trending on open; click sends immediately (the caller handles that). */
export function GifPicker({ onPick, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Gif[]>([])
  const [page, setPage] = useState(1)
  const [hasNext, setHasNext] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const sentinel = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // Fetch one page. Each call gets a sequence number so a slower, older response never overwrites a newer one.
  const load = (q: string, nextPage: number) => {
    const mine = ++seq.current
    setLoading(true)
    setError(null)
    const request = q.trim() ? gifApi.search(q.trim(), nextPage) : gifApi.trending(nextPage)
    request
      .then((res) => {
        if (mine !== seq.current) return
        setItems((cur) => (nextPage === 1 ? res.items : [...cur, ...res.items]))
        setHasNext(res.hasNext)
        setPage(nextPage)
      })
      .catch((err: unknown) => {
        if (mine !== seq.current) return
        setError(err instanceof Error ? err.message : 'GIF search is unavailable right now')
        if (nextPage === 1) setItems([])
        setHasNext(false)
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false)
      })
  }

  // Trending on open, then debounced search as the user types.
  useEffect(() => {
    inputRef.current?.focus()
    load('', 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const t = window.setTimeout(() => load(query, 1), query.trim() === '' ? 0 : DEBOUNCE_MS)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  // Infinite scroll: load the next page when the sentinel below the grid comes into view.
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasNext || loading || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) load(query, page + 1)
    }, { rootMargin: '120px' })
    io.observe(el)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasNext, loading, page, query])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    }
  }

  return (
    <div className="gif-picker" role="dialog" aria-label="GIF search" data-testid="gif-picker" onKeyDown={onKeyDown}>
      <div className="gif-picker-head">
        <input
          ref={inputRef}
          type="search"
          className="gif-search"
          data-testid="gif-search-input"
          placeholder="Search KLIPY"
          aria-label="Search KLIPY"
          maxLength={MAX_QUERY}
          value={query}
          onChange={(e) => setQuery(e.target.value.slice(0, MAX_QUERY))}
        />
        <button type="button" className="gif-close" aria-label="Close GIF search" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      {error && (
        <p className="gif-status" role="alert" data-testid="gif-error">
          {error}
        </p>
      )}
      {!error && !loading && items.length === 0 && (
        <p className="gif-status" data-testid="gif-empty">No GIFs found.</p>
      )}

      <div className="gif-grid" data-testid="gif-grid">
        {items.map((gif) => (
          <button
            key={gif.id}
            type="button"
            className="gif-tile"
            data-testid="gif-result"
            aria-label={gif.title ? `Send GIF: ${gif.title}` : 'Send GIF'}
            onClick={() => onPick(gif)}
          >
            <img
              src={gif.preview.url}
              alt={gif.title || 'GIF'}
              width={gif.preview.width || undefined}
              height={gif.preview.height || undefined}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={(e) => {
                // Preview failed (blocked network, missing size): try the full GIF once, then hide the tile.
                const img = e.currentTarget
                if (img.dataset.fallback !== '1' && gif.full.url !== gif.preview.url) {
                  img.dataset.fallback = '1'
                  img.src = gif.full.url
                } else {
                  const tile = img.closest('.gif-tile') as HTMLElement | null
                  if (tile) tile.style.display = 'none'
                }
              }}
            />
          </button>
        ))}
      </div>

      <div ref={sentinel} className="gif-sentinel" aria-hidden="true" />
      {loading && <p className="gif-status" role="status">Loading…</p>}
      {hasNext && !loading && (
        <button type="button" className="gif-more" onClick={() => load(query, page + 1)}>
          Load more
        </button>
      )}
      <div className="gif-footer">Powered by KLIPY</div>
    </div>
  )
}
