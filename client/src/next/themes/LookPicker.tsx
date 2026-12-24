import { useState, type CSSProperties } from 'react'
import { Icon } from '../../ds'
import { getLook, setLook, type Look } from '../../components/settings/appearance'

export const ACCENTS: { id: string; name: string }[] = [
  { id: '#d61f5e', name: 'Pink' }, { id: '#d92d20', name: 'Red' }, { id: '#c2540a', name: 'Orange' }, { id: '#a16207', name: 'Gold' }, { id: '#15803d', name: 'Green' },
  { id: '#0e7490', name: 'Teal' }, { id: '#1d6fe0', name: 'Blue' }, { id: '#6d3df0', name: 'Violet' }, { id: '#a21caf', name: 'Plum' }, { id: '#475569', name: 'Slate' },
]
const BUBBLES: { id: Look['bubble']; name: string }[] = [{ id: 'round', name: 'Round' }, { id: 'soft', name: 'Soft' }, { id: 'square', name: 'Square' }]
const FACES: { id: Look['font']; name: string }[] = [{ id: 'default', name: 'Normal' }, { id: 'round', name: 'Rounded' }, { id: 'serif', name: 'Bookish' }, { id: 'mono', name: 'Typewriter' }]

/** My own colour, bubble shape and lettering, over whichever theme is on. Changes show at once everywhere. */
export function LookPicker() {
  const [look, set] = useState<Look>(getLook)
  const change = (p: Partial<Look>) => { setLook(p); set(getLook()) }
  const own = look.accent !== null && !ACCENTS.some((a) => a.id === look.accent)
  return (
    <section className="tp-controls ds-glass" data-testid="look-picker">
      <div className="tp-ctl tp-wide">
        <div className="tp-ctl-head"><strong>Your color</strong><span>Works on top of any theme. Only you see it.</span></div>
        <div className="tp-swatches" role="radiogroup" aria-label="Your color">
          <button type="button" role="radio" aria-checked={look.accent === null} className="tp-sw tp-sw--none" data-testid="accent-theme" onClick={() => change({ accent: null })}>Theme's own</button>
          {ACCENTS.map((a) => (
            <button key={a.id} type="button" role="radio" aria-checked={look.accent === a.id} aria-label={a.name} title={a.name} className="tp-sw" style={{ '--sw': a.id } as CSSProperties} data-testid={`accent-${a.name.toLowerCase()}`} onClick={() => change({ accent: a.id })}>
              {look.accent === a.id && <Icon name="check" size={16} />}
            </button>
          ))}
          <label className={`tp-sw tp-sw--any${own ? ' is-on' : ''}`} title="Any color" style={own ? { '--sw': look.accent } as CSSProperties : undefined}>
            <Icon name={own ? 'check' : 'plus'} size={16} />
            <input type="color" aria-label="Any color" data-testid="accent-any" value={look.accent ?? '#d61f5e'} onChange={(e) => change({ accent: e.target.value.toLowerCase() })} />
          </label>
        </div>
      </div>
      <div className="tp-ctl">
        <div className="tp-ctl-head"><strong>Bubbles</strong></div>
        <div className="tp-picks" role="radiogroup" aria-label="Bubble shape">
          {BUBBLES.map((b) => <button key={b.id} type="button" role="radio" aria-checked={look.bubble === b.id} className="tp-pick" data-testid={`bubble-${b.id}`} onClick={() => change({ bubble: b.id })}><i className="tp-shape" data-shape={b.id} aria-hidden="true" />{b.name}</button>)}
        </div>
      </div>
      <div className="tp-ctl">
        <div className="tp-ctl-head"><strong>Lettering</strong></div>
        <div className="tp-picks" role="radiogroup" aria-label="Lettering">
          {FACES.map((f) => <button key={f.id} type="button" role="radio" aria-checked={look.font === f.id} className="tp-pick" data-testid={`face-${f.id}`} onClick={() => change({ font: f.id })}><i className="tp-aa" data-aa={f.id} aria-hidden="true">Aa</i>{f.name}</button>)}
        </div>
      </div>
    </section>
  )
}
