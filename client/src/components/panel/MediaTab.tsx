import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../../api'
import type { MediaItem, MediaKind } from '../../types'
import { EmptyState, Skeleton } from '../../ui'
import { Icon } from '../Icon'
import { FIcon } from '../featureIcons'
import { displayUrl, isWebUrl, observeVisible, shortDate, uniqueBy } from './format'
import { jumpTo } from './panelActions'

const KINDS: { id: MediaKind; label: string }[] = [
  { id: 'images', label: 'Images' },
  { id: 'files', label: 'Files' },
  { id: 'links', label: 'Links' },
]

interface MediaState {
  items: MediaItem[]
  hasMore: boolean
  loading: boolean
  error: string | null
}

const EMPTY_STATE: MediaState = { items: [], hasMore: false, loading: true, error: null }

function itemKey(it: MediaItem): string {
  return `${it.messageId}-${it.url ?? it.attachment?.url ?? ''}`
}

/** Shared images, files and links in one conversation. Newest first, loaded a page at a time. */
export function MediaTab({ conversationId }: { conversationId: number }) {
  const [kind, setKind] = useState<MediaKind>('images')
  const [state, setState] = useState<MediaState>(EMPTY_STATE)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const busyRef = useRef(false)

  // Reset and load the first page whenever the conversation or kind changes.
  useEffect(() => {
    let cancelled = false
    busyRef.current = true
    setState(EMPTY_STATE)
    api
      .media(conversationId, kind)
      .then((res) => {
        if (!cancelled) setState({ items: uniqueBy(res.items, itemKey), hasMore: res.hasMore, loading: false, error: null })
      })
      .catch((err) => {
        if (!cancelled) setState({ items: [], hasMore: false, loading: false, error: errorMessage(err) })
      })
      .finally(() => {
        busyRef.current = false
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, kind])

  const loadMore = () => {
    if (busyRef.current || !state.hasMore || state.items.length === 0) return
    const before = Math.min(...state.items.map((it) => it.messageId))
    busyRef.current = true
    setState((s) => ({ ...s, loading: true, error: null }))
    api
      .media(conversationId, kind, before)
      .then((res) => {
        setState((s) => ({
          items: uniqueBy([...s.items, ...res.items], itemKey),
          hasMore: res.hasMore,
          loading: false,
          error: null,
        }))
      })
      .catch((err) => setState((s) => ({ ...s, loading: false, error: errorMessage(err) })))
      .finally(() => {
        busyRef.current = false
      })
  }

  // Infinite scroll: fetch the next page when the sentinel at the bottom becomes visible.
  const canLoad = state.hasMore && !state.loading && !state.error
  useEffect(() => observeVisible(canLoad ? sentinelRef.current : null, loadMore), [canLoad, state.items.length])

  const empty = !state.loading && !state.error && state.items.length === 0

  return (
    <div className="media-tab">
      <div className="sp-segmented" role="group" aria-label="Media type">
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            className={kind === k.id ? 'on' : ''}
            aria-pressed={kind === k.id}
            data-testid={`panel-media-kind-${k.id}`}
            onClick={() => setKind(k.id)}
          >
            {k.label}
          </button>
        ))}
      </div>

      {state.error && (
        <div className="form-error" role="alert">
          {state.error}
        </div>
      )}

      {state.items.length === 0 && state.loading && (
        <div className="sp-skeletons" aria-label="Loading">
          <Skeleton h={28} />
          <Skeleton h={28} />
          <Skeleton h={28} />
        </div>
      )}

      {empty && (
        <EmptyState
          title={kind === 'images' ? 'No photos yet' : kind === 'files' ? 'No files yet' : 'No links yet'}
          body="Things shared in this chat show up here."
        />
      )}

      {kind === 'images' && state.items.length > 0 && (
        <div className="media-grid" data-testid="panel-media-grid">
          {state.items.map((it) => {
            const src = it.attachment?.url ?? it.url
            if (!src || !isWebUrlOrPath(src)) return null
            return (
              <button
                key={itemKey(it)}
                type="button"
                className="media-thumb"
                data-testid="panel-media-item"
                aria-label={`Photo from ${it.author.displayName}, ${shortDate(it.createdAt)}. Show in chat`}
                title="Show in chat"
                onClick={() => void jumpTo(conversationId, it.messageId)}
              >
                <img src={src} alt="" loading="lazy" />
              </button>
            )
          })}
        </div>
      )}

      {kind === 'files' && state.items.length > 0 && (
        <ul className="media-list" data-testid="panel-media-list">
          {state.items.map((it) => {
            const att = it.attachment
            if (!att) return null
            return (
              <li key={itemKey(it)} className="media-row" data-testid="panel-media-item">
                <Icon name="paperclip" size={16} />
                <div className="media-row-text">
                  <a href={att.url} target="_blank" rel="noopener noreferrer" download className="media-row-title">
                    {att.name}
                  </a>
                  <div className="muted-text">
                    {it.author.displayName} · {shortDate(it.createdAt)}
                  </div>
                </div>
                <button type="button" className="link-btn" onClick={() => void jumpTo(conversationId, it.messageId)}>
                  Show
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {kind === 'links' && state.items.length > 0 && (
        <ul className="media-list" data-testid="panel-media-list">
          {state.items.map((it) => {
            if (!it.url || !isWebUrl(it.url)) return null
            return (
              <li key={itemKey(it)} className="media-row" data-testid="panel-media-item">
                <FIcon name="chevron" size={16} />
                <div className="media-row-text">
                  <a href={it.url} target="_blank" rel="noopener noreferrer" className="media-row-title">
                    {displayUrl(it.url)}
                  </a>
                  <div className="muted-text">
                    {it.author.displayName} · {shortDate(it.createdAt)}
                  </div>
                </div>
                <button type="button" className="link-btn" onClick={() => void jumpTo(conversationId, it.messageId)}>
                  Show
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {state.loading && state.items.length > 0 && <div className="muted-text sp-center">Loading more...</div>}
      {state.hasMore && <div ref={sentinelRef} className="sp-sentinel" aria-hidden="true" />}
    </div>
  )
}

/** Attachment URLs are /uploads paths or absolute http(s) URLs. */
function isWebUrlOrPath(value: string): boolean {
  return value.startsWith('/') || isWebUrl(value)
}
