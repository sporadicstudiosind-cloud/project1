import { usePresence } from '../../motion/usePresence'
import './scroll.css'

interface JumpToLatestProps {
  /** Whether the button should show. It stays mounted for a short fade-out after this turns false. */
  open: boolean
  /** Messages that arrived while the viewer was scrolled up. */
  count: number
  onClick: () => void
}

/** Floating button shown when the viewer is far from the newest message. */
export function JumpToLatest({ open, count, onClick }: JumpToLatestProps) {
  const { present, closing } = usePresence(open, 160)
  if (!present) return null
  const label = count > 0 ? `${count} new ${count === 1 ? 'message' : 'messages'}, jump to latest` : 'Jump to latest'
  return (
    <button
      type="button"
      className={`jump-latest${count > 0 ? ' has-new' : ''}`}
      data-testid="jump-to-latest"
      data-closing={closing ? '' : undefined}
      inert={closing}
      aria-label={label}
      onClick={onClick}
    >
      {count > 0 && <span className="jump-latest-count">{count > 99 ? '99+' : count}</span>}
      <span>{count > 0 ? 'New messages' : 'Latest'}</span>
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 5v14M5 12l7 7 7-7" />
      </svg>
    </button>
  )
}
