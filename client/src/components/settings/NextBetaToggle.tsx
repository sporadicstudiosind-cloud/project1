/** The new design (1.5 and later) is the default; this puts just this device back on classic 1.4, or returns. */
export function NextBetaToggle() {
  let on = true
  try { on = localStorage.getItem('sc-next') !== '0' } catch { /* blocked */ }
  const flip = () => {
    try { localStorage.setItem('sc-next', on ? '0' : '1') } catch { /* blocked */ }
    location.reload()
  }
  return (
    <div className="next-beta" data-testid="next-beta">
      <div className="next-beta-text">
        <div className="next-beta-title">SillyChat 1.7</div>
        <div className="next-beta-sub">{on ? 'You’re on the new design. Turn off to use classic 1.4 on this device.' : 'You’re on classic 1.4. Turn on for the new design, invites and credits.'}</div>
      </div>
      <button type="button" role="switch" aria-checked={on} className={`next-beta-switch${on ? ' is-on' : ''}`} onClick={flip} data-testid="next-beta-toggle"
        aria-label={on ? 'Switch back to SillyChat 1.4' : 'Turn on SillyChat 1.7'}>
        <span className="next-beta-knob" />
      </button>
    </div>
  )
}
