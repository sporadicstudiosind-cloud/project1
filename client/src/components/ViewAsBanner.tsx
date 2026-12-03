import { exitViewAs, useViewAs } from '../viewAs'

/** ---- view as ---- Pinned bar while impersonating; Exit reloads into the real session. */
export function ViewAsBanner() {
  const who = useViewAs()
  if (!who) return null
  return (
    <div className="viewas-banner" role="status" data-testid="viewas-banner">
      <span aria-hidden="true">👁</span>
      <span>Viewing as <strong>{who.displayName}</strong> <span className="viewas-handle">@{who.username}</span> · read-only</span>
      <button type="button" className="btn small" onClick={exitViewAs} data-testid="viewas-exit">Exit</button>
    </div>
  )
}
