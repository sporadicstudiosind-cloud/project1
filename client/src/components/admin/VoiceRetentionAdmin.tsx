import { useEffect, useState } from 'react'
import { req } from '../../api'

// ---- media ---- Admin -> Settings card: auto-delete voice messages after N hours (0 = keep forever).
// Self-contained like ThemeAdmin. Needs the delete_messages permission (mods have it by default).
const PRESETS: { label: string; hours: number }[] = [
  { label: 'Keep forever', hours: 0 },
  { label: '24 hours', hours: 24 },
  { label: '3 days', hours: 72 },
  { label: '7 days', hours: 168 },
  { label: '30 days', hours: 720 },
]
interface S { voice_retention_hours?: number }

export function VoiceRetentionAdmin() {
  const [hours, setHours] = useState<number | null>(null)
  const [custom, setCustom] = useState('')
  const [customOpen, setCustomOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    req<S>('GET', '/admin/settings')
      .then((s) => {
        const h = Number(s.voice_retention_hours) || 0
        setHours(h)
        setCustom(String(h))
        setCustomOpen(!PRESETS.some((p) => p.hours === h))
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  const save = async (next: number) => {
    setError(null)
    setSaved(false)
    if (!Number.isInteger(next) || next < 0 || next > 8760) { setError('Enter a whole number of hours from 0 to 8760'); return }
    try {
      const s = await req<S>('PATCH', '/admin/settings', { voice_retention_hours: next })
      setHours(Number(s.voice_retention_hours) || 0)
      setSaved(true)
      window.setTimeout(() => setSaved(false), 1800)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    }
  }

  const isCustom = hours !== null && (customOpen || !PRESETS.some((p) => p.hours === hours))
  return (
    <section className="admin-card stack" data-testid="admin-voice-retention">
      <h3 className="settings-h2">Voice messages</h3>
      <p className="field-hint">
        Delete voice messages automatically after a set time. The audio file is removed and the message shows as deleted. Text and photos are never touched.
      </p>
      {hours !== null && (
        <>
          <div className="media-voice-presets" role="radiogroup" aria-label="Voice message retention">
            {PRESETS.map((p) => (
              <button
                key={p.hours}
                type="button"
                role="radio"
                aria-checked={!isCustom && hours === p.hours}
                data-testid={`admin-voice-retention-${p.hours}`}
                className={`btn small${!isCustom && hours === p.hours ? ' is-on' : ' ghost'}`}
                onClick={() => { setCustomOpen(false); setCustom(String(p.hours)); void save(p.hours) }}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              role="radio"
              aria-checked={isCustom}
              data-testid="admin-voice-retention-custom"
              className={`btn small${isCustom ? ' is-on' : ' ghost'}`}
              onClick={() => setCustomOpen(true)}
            >
              Custom hours
            </button>
          </div>
          {isCustom && (
            <form className="media-voice-custom" onSubmit={(e) => { e.preventDefault(); void save(Number(custom)) }}>
              <input
                type="number" min={0} max={8760} step={1} inputMode="numeric" aria-label="Retention in hours"
                data-testid="admin-voice-retention-hours" value={custom} onChange={(e) => setCustom(e.target.value)}
              />
              <span>hours</span>
              <button type="submit" className="btn small" data-testid="admin-voice-retention-save">Save</button>
            </form>
          )}
        </>
      )}
      {saved && <div className="notice-ok" role="status">Saved</div>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </section>
  )
}
