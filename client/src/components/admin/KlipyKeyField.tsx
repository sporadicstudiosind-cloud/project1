import { useEffect, useState } from 'react'
import { req } from '../../api'

// KLIPY (GIF search) key and on/off switch for Admin > Settings > AI moderation. Self-contained: it reads and
// writes /api/admin/settings itself, so the main settings save flow is unchanged. The key is write-only: the
// server only ever returns klipy_key_set and a short hint.
interface GifSettings {
  klipy_key_set: boolean
  klipy_key_hint: string
  gifs_enabled: boolean
}

export function KlipyKeyField() {
  const [current, setCurrent] = useState<GifSettings | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = () =>
    req<GifSettings>('GET', '/admin/settings')
      .then(setCurrent)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load GIF settings'))

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = async (patch: Partial<{ klipy_api_key: string; gifs_enabled: boolean }>) => {
    setBusy(true)
    setError(null)
    try {
      const next = await req<GifSettings>('PATCH', '/admin/settings', patch)
      setCurrent(next)
      if ('klipy_api_key' in patch) setKey('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  if (!current) return null

  return (
    <div className="settings-subsection" data-testid="admin-gifs">
      <h4>GIFs (KLIPY)</h4>
      <label className="field">
        <span className="label">KLIPY API key</span>
        <div className="key-row">
          <input
            className="input"
            type="password"
            data-testid="admin-klipy-key-input"
            autoComplete="off"
            spellCheck={false}
            placeholder={current.klipy_key_set ? 'Enter a new key to replace it' : 'KLIPY key'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <button
            type="button"
            className="btn small"
            data-testid="admin-klipy-key-save"
            disabled={busy || key.trim() === ''}
            onClick={() => void save({ klipy_api_key: key.trim() })}
          >
            Save key
          </button>
          {current.klipy_key_set && (
            <button
              type="button"
              className="btn small danger"
              data-testid="admin-klipy-key-clear"
              disabled={busy}
              onClick={() => void save({ klipy_api_key: '' })}
            >
              Clear
            </button>
          )}
        </div>
        <span className="help-text">
          {current.klipy_key_set ? (
            <>
              Key set: <code>{current.klipy_key_hint}</code>.{' '}
            </>
          ) : (
            'No key set. GIF search stays off until a key is added. '
          )}
          Search is filtered to KLIPY's strictest content level and runs through the server. Show &quot;Powered by
          KLIPY&quot; wherever GIF search appears.
        </span>
      </label>
      <label className="field">
        <span className="label">GIF search</span>
        <input
          type="checkbox"
          data-testid="admin-gifs-toggle"
          checked={current.gifs_enabled}
          disabled={busy}
          onChange={(e) => void save({ gifs_enabled: e.target.checked })}
        />
        <span className="help-text">Lets members search and send GIFs. Only works while a key is set.</span>
      </label>
      {error && <p className="help-text" role="alert">{error}</p>}
    </div>
  )
}
