import { useEffect, useState, type KeyboardEvent } from 'react'
import { req } from '../../api'

// ---- image scan ---- Settings -> AI moderation: AI check of photos people send. Self-contained (own GET/PATCH), rendered
// inside the AI section, which only shows for manage_ai (the server checks the same permission for these keys).
interface S {
  image_ai_scan?: boolean
  image_ai_model?: string
  image_ai_autohide?: boolean
  image_ai_autohide_confidence?: number
  image_ai_daily_limit?: number
  image_ai_scanned_today?: number
}
const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it'

export function ImageScanAdmin() {
  const [s, setS] = useState<S | null>(null)
  const [model, setModel] = useState('')
  const [limit, setLimit] = useState('')
  const [conf, setConf] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const load = (next: S) => {
    setS(next)
    setModel(next.image_ai_model ?? DEFAULT_MODEL)
    setLimit(String(next.image_ai_daily_limit ?? 300))
    setConf(String(Math.round((next.image_ai_autohide_confidence ?? 0.85) * 100)))
  }
  useEffect(() => {
    req<S>('GET', '/admin/settings').then(load).catch((e: Error) => setError(e.message))
  }, [])

  const save = async (patch: S) => {
    setError(null)
    setSaved(false)
    try {
      load(await req<S>('PATCH', '/admin/settings', patch))
      setSaved(true)
      window.setTimeout(() => setSaved(false), 1800)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    }
  }
  const saveNumbers = () => {
    const n = Number(limit)
    const c = Number(conf)
    if (!Number.isInteger(n) || n < 0 || n > 100000) { setError('Daily limit: a whole number from 0 to 100000'); return }
    if (!Number.isFinite(c) || c < 50 || c > 100) { setError('Auto-hide confidence: a percentage from 50 to 100'); return }
    void save({ image_ai_model: model.trim() || DEFAULT_MODEL, image_ai_daily_limit: n, image_ai_autohide_confidence: Math.round(c) / 100 })
  }
  // These inputs live inside the settings <form>: Enter saves this card instead of submitting the whole form.
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); saveNumbers() } }

  return (
    <fieldset className="perm-fieldset" data-testid="admin-image-scan">
      <h4>Photo scanning</h4>
      <p className="help-text">
        Photos people send are checked by AI after they are delivered (sending never waits). Unsafe photos are flagged into
        the moderation queue; confident sexual, gore or self-harm results are hidden pending review. Only the category and
        confidence are stored, never the image. GIFs from the GIF picker are not scanned.
      </p>
      {s && (
        <>
          <label className="toggle-row">
            <input type="checkbox" checked={s.image_ai_scan !== false} data-testid="admin-image-scan-toggle"
              onChange={(e) => void save({ image_ai_scan: e.target.checked })} />
            <span>Scan photos with AI</span>
          </label>
          <label className="toggle-row">
            <input type="checkbox" checked={s.image_ai_autohide !== false} data-testid="admin-image-autohide-toggle"
              onChange={(e) => void save({ image_ai_autohide: e.target.checked })} />
            <span>Auto-hide confident severe results until reviewed</span>
          </label>
          <div className="field-grid">
            <label className="field">
              <span className="label">Vision model</span>
              <input className="input" data-testid="admin-image-model-input" value={model} onKeyDown={onEnter} onChange={(e) => setModel(e.target.value)} />
              <span className="help-text">Workers AI model that accepts images. Default: <code>{DEFAULT_MODEL}</code>.</span>
            </label>
            <label className="field">
              <span className="label">Daily scan limit</span>
              <input className="input" type="number" min={0} data-testid="admin-image-limit-input" value={limit} onKeyDown={onEnter} onChange={(e) => setLimit(e.target.value)} />
              <span className="help-text">Photos scanned per day (UTC); more are skipped. 0 = no limit. Shares the free daily AI allocation with text moderation.</span>
            </label>
            <label className="field">
              <span className="label">Auto-hide confidence (%)</span>
              <input className="input" type="number" min={50} max={100} data-testid="admin-image-confidence-input" value={conf} onKeyDown={onEnter} onChange={(e) => setConf(e.target.value)} />
              <span className="help-text">How sure the model must be before a photo is hidden.</span>
            </label>
          </div>
          <p className="help-text" data-testid="admin-image-scanned-today">
            Images scanned today: <strong>{s.image_ai_scanned_today ?? 0}</strong>
            {Number(s.image_ai_daily_limit) > 0 ? ` of ${s.image_ai_daily_limit}` : ''}
          </p>
          <div>
            <button type="button" className="btn" data-testid="admin-image-save" onClick={saveNumbers}>Save photo scanning</button>
            {saved && <span className="help-text"> Saved</span>}
          </div>
        </>
      )}
      {error && <div className="form-error" role="alert">{error}</div>}
    </fieldset>
  )
}
