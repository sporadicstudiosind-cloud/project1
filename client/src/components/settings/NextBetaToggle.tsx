import type { Me } from '../../types'

/** "SillyChat Next" beta switch. Shown to the owner and to anyone the owner gave Next access. Per device. */
export function NextBetaToggle({ me }: { me: Me }) {
  const allowed = me.role === 'owner' || (me as any).nextAccess === true
  if (!allowed) return null
  let local: string | null = null
  try { local = localStorage.getItem('sc-next') } catch { /* blocked */ }
  const on = local === '0' ? false : ((me as any).nextAccess === true || local === '1')
  const flip = () => {
    try { localStorage.setItem('sc-next', on ? '0' : '1') } catch { /* blocked */ }
    location.reload()
  }
  return (
    <div className="next-beta" data-testid="next-beta">
      <div className="next-beta-text">
        <div className="next-beta-title">SillyChat Next <span className="next-beta-badge">BETA</span></div>
        <div className="next-beta-sub">{on ? 'You’re trying the new 1.5 design. Things may break; switch back any time.' : 'Try the new 1.5 design early. You can switch back any time.'}</div>
      </div>
      <button type="button" role="switch" aria-checked={on} className={`next-beta-switch${on ? ' is-on' : ''}`} onClick={flip} data-testid="next-beta-toggle"
        aria-label={on ? 'Switch back to SillyChat 1.4' : 'Turn on SillyChat Next'}>
        <span className="next-beta-knob" />
      </button>
    </div>
  )
}
