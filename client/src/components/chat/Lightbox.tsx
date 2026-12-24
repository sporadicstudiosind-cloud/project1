import { useBackLayer } from '../../backstack'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAppState } from '../../hooks'
import { useFocusTrap } from '../../ui'
import type { Message } from '../../types'
import './message.css'

interface LightboxProps {
  conversationId: number
  /** The image that was clicked. */
  messageId: number
  onClose: () => void
}

/**
 * Full-screen image viewer. Arrows move between the images loaded in this conversation
 * (older pages are not loaded here). Esc closes; the zoom button toggles fit and 100%.
 */
export function Lightbox({ conversationId, messageId, onClose }: LightboxProps) {
  const items = useAppState().messages[conversationId]?.items
  const images = useMemo<Message[]>(
    () => (items ?? []).filter((m) => !m.deleted && m.attachment?.type.startsWith('image/')),
    [items],
  )
  const [currentId, setCurrentId] = useState(messageId)
  const [actualSize, setActualSize] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, true)
  useBackLayer(true, onClose)

  const index = images.findIndex((m) => m.id === currentId)
  const current = index >= 0 ? images[index] : undefined
  const prev = index > 0 ? images[index - 1] : undefined
  const next = index >= 0 && index < images.length - 1 ? images[index + 1] : undefined

  // Focus the dialog on open and hand focus back to the element that opened it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    dialogRef.current?.focus()
    return () => opener?.focus?.()
  }, [])

  // The image disappeared (deleted or moderated away): close instead of showing nothing.
  useEffect(() => {
    if (!current) onClose()
  }, [current, onClose])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowLeft' && prev) {
        e.preventDefault()
        setCurrentId(prev.id)
      } else if (e.key === 'ArrowRight' && next) {
        e.preventDefault()
        setCurrentId(next.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, prev, next])

  if (!current?.attachment) return null
  const { url, name } = current.attachment

  return createPortal(
    <div
      className="lightbox-backdrop"
      data-testid="lightbox"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={`Image: ${name}`}
        tabIndex={-1}
      >
        <div className="lightbox-bar">
          <span className="lightbox-name" title={name}>
            {name}
          </span>
          <span className="lightbox-count" aria-live="polite">
            {index + 1} / {images.length}
          </span>
          <button
            type="button"
            className="lightbox-btn"
            data-testid="lightbox-zoom"
            onClick={() => setActualSize((v) => !v)}
            aria-pressed={actualSize}
          >
            {actualSize ? 'Fit' : '100%'}
          </button>
          <a className="lightbox-btn" href={url} download={name} data-testid="lightbox-download" aria-label="Download image">
            <DownloadIcon />
          </a>
          <button type="button" className="lightbox-btn" aria-label="Close" data-testid="lightbox-close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className={`lightbox-stage${actualSize ? ' actual' : ''}`}>
          <img key={current.id} src={url} alt={name} className={actualSize ? 'actual' : 'fit'} />
        </div>

        {prev && (
          <button
            type="button"
            className="lightbox-nav prev"
            aria-label="Previous image"
            data-testid="lightbox-prev"
            onClick={() => setCurrentId(prev.id)}
          >
            <ChevronIcon dir="left" />
          </button>
        )}
        {next && (
          <button
            type="button"
            className="lightbox-nav next"
            aria-label="Next image"
            data-testid="lightbox-next"
            onClick={() => setCurrentId(next.id)}
          >
            <ChevronIcon dir="right" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  )
}

function DownloadIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5" />
      <path d="M12 15V3" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  )
}

function ChevronIcon({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={dir === 'left' ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6'} />
    </svg>
  )
}
