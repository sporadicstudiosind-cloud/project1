import { useState } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import type { Me } from '../../types'
import { bannerStyle, BANNER_SWATCHES } from '../panel/banner'
import '../panel/banner.css'

/** Settings → Profile: pick the colour of the strip shown above your avatar on profile cards (saved on your account). */
export function BannerColorPicker({ me }: { me: Me }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const current = me.bannerColor ?? null

  const save = async (color: string | null) => {
    if (color === current) return
    setBusy(true)
    setError(null)
    try {
      const { user } = await api.updateMe({ bannerColor: color })
      actions.applyUser(user)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack-tight" data-testid="settings-banner-color">
      <h4 className="settings-h2">Profile banner</h4>
      <p className="field-hint">A colour strip above your avatar on your profile card.</p>
      <div className="banner-preview" style={bannerStyle(current)} aria-hidden="true" />
      <div className="banner-swatches" role="radiogroup" aria-label="Banner color">
        <button
          type="button" role="radio" aria-checked={current === null} disabled={busy}
          className={`banner-none${current === null ? ' is-on' : ''}`}
          data-testid="banner-color-none" onClick={() => void save(null)}
        >
          None
        </button>
        {BANNER_SWATCHES.map((c) => (
          <button
            key={c} type="button" role="radio" aria-checked={current === c} aria-label={`Banner color ${c}`} disabled={busy}
            className={`banner-swatch${current === c ? ' is-on' : ''}`}
            style={{ background: c }} data-testid={`banner-color-${c.slice(1)}`} onClick={() => void save(c)}
          />
        ))}
        <label className="banner-custom">
          <span className="sr-only">Custom banner color</span>
          <input
            className="color-input" type="color" data-testid="banner-color-custom" disabled={busy}
            value={current ?? '#7c5cff'} onChange={(e) => void save(e.target.value)}
          />
        </label>
      </div>
      {error && <div className="form-error">{error}</div>}
    </div>
  )
}
