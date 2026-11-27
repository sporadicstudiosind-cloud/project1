import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { gifApi, gifSrc, retryGif, type Gif } from '../../gifApi'
import { Icon } from '../Icon'
import './gif.css'

const DEBOUNCE_MS = 550        // wait for a pause in typing before asking KLIPY
const PAGE_GAP_MS = 900         // at most one extra page per ~second
const MAX_AUTO_PAGES = 5        // after this, the user taps Load more
// Session cache: reopening the picker or retyping a query costs no request.
const cache = new Map<string, { items: Gif[]; hasNext: boolean }>()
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
  const scroller = useRef<HTMLDivElement | null>(null)
  const lastPageAt = useRef(0)
  const picked = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // Fetch one page. Each call gets a sequence number so a slower, older response never overwrites a newer one.
  const load = (q: string, nextPage: number) => {
    const mine = ++seq.current
    const key = `${q.trim().toLowerCase()}|${nextPage}`
    const hit = cache.get(key)
    if (hit) {
      setItems((cur) => (nextPage === 1 ? hit.items : [...cur, ...hit.items]))
      setHasNext(hit.hasNext)
      setPage(nextPage)
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    lastPageAt.current = Date.now()
    const request = q.trim() ? gifApi.search(q.trim(), nextPage) : gifApi.trending(nextPage)
    request
      .then((res) => {
        cache.set(key, { items: res.items, hasNext: res.hasNext })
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
    // On touch screens the keyboard would cover the GIFs, so only focus the search box where there is a hardware keyboard.
    if (!window.matchMedia('(pointer: coarse)').matches) inputRef.current?.focus()
  }, [])

  // Tap outside closes the picker (the composer's GIF button toggles it itself).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null
      if (!t || t.closest('.gif-picker, [data-testid="gif-button"], .modal-backdrop, [role="menu"]')) return
      onClose()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep the panel inside the visible area when an on-screen keyboard shrinks the visual viewport.
  useEffect(() => {
    const vv = window.visualViewport
    const root = scroller.current?.closest<HTMLElement>('.gif-picker')
    if (!vv || !root) return
    const fit = () => root.style.setProperty('--gif-vh', `${Math.round(vv.height)}px`)
    fit()
    vv.addEventListener('resize', fit)
    return () => vv.removeEventListener('resize', fit)
  }, [])

  useEffect(() => {
    const q = query.trim()
    if (q.length === 1) return // one letter isn't worth a request; keep what's on screen
    const t = window.setTimeout(() => {
      scroller.current?.scrollTo({ top: 0 })
      load(query, 1)
    }, q === '' ? 0 : DEBOUNCE_MS)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  // Infinite scroll: load the next page when the sentinel below the grid comes into view.
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasNext || loading || page >= MAX_AUTO_PAGES || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      if (Date.now() - lastPageAt.current < PAGE_GAP_MS) return
      load(query, page + 1)
    }, { root: scroller.current, rootMargin: '200px' })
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
      {loading && <div className="gif-loading" role="status" aria-label="Loading GIFs"><span /></div>}

      <div className="gif-scroll" ref={scroller}>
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
            style={{ aspectRatio: gif.preview.width && gif.preview.height ? `${gif.preview.width} / ${gif.preview.height}` : '1 / 1' }}
            onClick={(e) => {
              if (picked.current) return
              picked.current = true
              e.currentTarget.classList.add('is-picked')
              onPick(gif)
            }}
          >
            <img
              src={gifSrc(gif.preview.url)}
              alt={gif.title || 'GIF'}
              width={gif.preview.width || undefined}
              height={gif.preview.height || undefined}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={(e) => {
                // Preview failed (blocked network, missing size): try the full GIF once, then hide the tile.
                const img = e.currentTarget
                if (img.dataset.fallback !== '1' && retryGif(img, img.dataset.cur ?? gif.preview.url)) return
                if (img.dataset.fallback !== '1' && gif.full.url !== gif.preview.url) {
                  img.dataset.fallback = '1'
                  img.dataset.cur = gif.full.url
                  delete img.dataset.gifRetried
                  img.src = gifSrc(gif.full.url)
                } else if (retryGif(img, img.dataset.cur ?? gif.preview.url)) {
                  return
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
      {hasNext && !loading && page >= MAX_AUTO_PAGES && (
        <button type="button" className="gif-more" onClick={() => load(query, page + 1)}>
          Load more
        </button>
      )}
      </div>
      <div className="gif-footer">Powered by KLIPY</div>
    </div>
  )
}
