import { Tooltip } from '../ui'

/** Owner-set verified tick. Renders nothing unless `verified`. Cleared by the server when the name changes. */
export function VerifiedTick({ verified, className }: { verified?: boolean | null; className?: string }) {
  if (!verified) return null
  return (
    <Tooltip label="Verified: the owner confirmed this is really them.">
      <span className={`verified-tick${className ? ` ${className}` : ''}`} data-testid="verified-tick" role="img" aria-label="Verified">
        <svg width={14} height={14} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path fill="currentColor" d="M12 1.8l2.6 2 3.2-.4 1.2 3 3 1.2-.4 3.2 2 2.6-2 2.6.4 3.2-3 1.2-1.2 3-3.2-.4-2.6 2-2.6-2-3.2.4-1.2-3-3-1.2.4-3.2-2-2.6 2-2.6-.4-3.2 3-1.2 1.2-3 3.2.4z" />
          <path d="m7.6 12.3 3 3 5.8-6" fill="none" stroke="#fff" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </Tooltip>
  )
}
