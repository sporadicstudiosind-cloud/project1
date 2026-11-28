import { useEffect, useState } from 'react'
import { req } from '../../api'
import { SWATCH } from '../../palette'

// Owner/admin control for themes: the default palette for everyone on Auto, and an "unlock all" switch.
// Self-contained like KlipyKeyField: reads and writes /api/admin/settings directly.
const NAMES: Record<string, string> = {
  bubblegum: 'Bubblegum', ocean: 'Ocean', forest: 'Forest', sunset: 'Sunset', retro: 'Retro',
  aurora: 'Aurora', mono: 'Mono', royal: 'Royal', neon: 'Neon Night',
  matcha: 'Matcha', lagoon: 'Lagoon', cherry: 'Cherry Soda', candy: 'Candy Floss', space: 'Space', ember: 'Ember',
  peach: 'Peach Fuzz', glacier: 'Glacier', lavender: 'Lavender Haze', midnight: 'Midnight Ink', golden: 'Golden Hour', deepsea: 'Deep Sea',
}
interface S { default_theme: string; themes_unlock_all: boolean }

export function ThemeAdmin() {
  const [s, setS] = useState<S | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    req<S>('GET', '/admin/settings').then(setS).catch((e: Error) => setError(e.message))
  }, [])

  const save = async (patch: Partial<S>) => {
    setError(null)
    setSaved(false)
    try {
      setS(await req<S>('PATCH', '/admin/settings', patch))
      setSaved(true)
      window.setTimeout(() => setSaved(false), 1800)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    }
  }

  return (
    <section className="admin-card stack" data-testid="admin-themes">
      <h3 className="settings-h2">Themes</h3>
      <p className="field-hint">The default theme applies to every account set to Auto, which is everyone until they pick their own.</p>
      {s && (
        <>
          <div className="theme-admin-grid" role="radiogroup" aria-label="Default theme">
            {Object.keys(NAMES).map((id) => {
              const [bg, surf, acc, hl] = SWATCH[id]
              const on = s.default_theme === id
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-testid={`admin-default-theme-${id}`}
                  className={`theme-admin-chip${on ? ' is-on' : ''}`}
                  onClick={() => void save({ default_theme: id })}
                >
                  <span className="theme-admin-sw" style={{ background: bg }}>
                    <i style={{ background: surf }} /><i style={{ background: acc }} /><i style={{ background: hl }} />
                  </span>
                  {NAMES[id]}
                </button>
              )
            })}
          </div>
          <label className="toggle-row">
            <input
              type="checkbox"
              data-testid="admin-themes-unlock-all"
              checked={s.themes_unlock_all}
              onChange={(e) => void save({ themes_unlock_all: e.target.checked })}
            />
            <span>Unlock every theme for everyone</span>
          </label>
          <span className="field-hint">When off, members unlock themes by chatting (sending messages, reacting, starting groups).</span>
        </>
      )}
      {saved && <div className="notice-ok" role="status">Saved</div>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </section>
  )
}
