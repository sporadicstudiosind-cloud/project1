import { useEffect, useState } from 'react'
import { autoEffects, getEffectsPref, onEffectsChange, setEffectsPref, type EffectsPref } from '../../motion'

const OPTIONS: { value: EffectsPref; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'full', label: 'Full' },
  { value: 'lite', label: 'Lite' },
]

/** Settings > Appearance > Effects: glass and spring motion (Full) or the lighter look (Lite). Stored per device. */
export function EffectsSetting() {
  const [pref, setPref] = useState<EffectsPref>(getEffectsPref)
  const [auto, setAuto] = useState(autoEffects)

  useEffect(() => onEffectsChange(() => setAuto(autoEffects())), [])

  const pick = (value: EffectsPref) => {
    setEffectsPref(value)
    setPref(value)
  }

  const hint =
    pref === 'full'
      ? 'Frosted glass and springy motion, on this device.'
      : pref === 'lite'
        ? 'Solid surfaces and quick fades. Easier on slower devices.'
        : `Using ${auto.level === 'full' ? 'Full' : 'Lite'}${auto.reason ? ` (${auto.reason})` : ''}. Chosen for this device.`

  return (
    <fieldset className="settings-fieldset">
      <legend className="label">Effects</legend>
      <div className="segmented" role="radiogroup" aria-label="Visual effects">
        {OPTIONS.map((o) => (
          <label key={o.value} className={`segment${pref === o.value ? ' selected' : ''}`}>
            <input
              type="radio"
              name="effects"
              value={o.value}
              checked={pref === o.value}
              data-testid={`settings-effects-${o.value}`}
              onChange={() => pick(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      <span className="field-hint">{hint}</span>
    </fieldset>
  )
}
