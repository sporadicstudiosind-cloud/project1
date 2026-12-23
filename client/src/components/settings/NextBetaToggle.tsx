/** 1.7 is the released app. On classic 1.4 this offers the way back; on 1.7 it is one quiet line for anyone having trouble. */
const classic = () => { try { return localStorage.getItem('sc-next') === '0' } catch { return false } }
function use(next: boolean) {
  try { localStorage.setItem('sc-next', next ? '1' : '0') } catch { /* blocked */ }
  location.reload()
}

export function TryNew() {
  if (!classic()) return null
  return (
    <div className="next-beta" data-testid="next-beta">
      <div className="next-beta-text">
        <div className="next-beta-title">SillyChat 1.7 is out</div>
        <div className="next-beta-sub">You’re on the old version. Get the new design, themes, calls, plans and credits.</div>
      </div>
      <button type="button" className="btn primary small" onClick={() => use(true)} data-testid="next-beta-toggle">Update now</button>
    </div>
  )
}

export function UseOld() {
  if (classic()) return null
  return <p className="muted-text next-old">SillyChat 1.7. Something not working? <button type="button" className="link-btn" data-testid="next-beta-toggle" onClick={() => use(false)}>Use the old version on this device</button></p>
}
