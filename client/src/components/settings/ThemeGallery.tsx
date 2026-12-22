import { useEffect, useState } from 'react'
import { actions } from '../../actions'
import { errorMessage } from '../../api'
import { chooseTheme, fetchThemes, type ThemeInfo, type ThemeState } from '../../palette'
import { useServerMeta } from '../shell/meta'
import type { Me } from '../../types'
import '../../themegallery.css'

/** A tiny chat drawn in the palette itself, so the card shows the real thing. */
function Preview({ id }: { id: string }) {
  return (
    <div className="tg-preview" data-palette={id === 'bubblegum' ? undefined : id} aria-hidden="true">
      <span className="tg-b tg-other">hey!</span>
      <span className="tg-b tg-mine">hi <i className="tg-hl">you</i></span>
    </div>
  )
}

export function ThemeGallery({ me }: { me: Me }) {
  const meta = useServerMeta()
  const [state, setState] = useState<ThemeState | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const selected = me.theme ?? null

  useEffect(() => {
    fetchThemes().then((s) => setState({ ...s, themes: s.themes.filter((t) => t.requirement?.stat !== 'shop') })).catch((e) => setError(errorMessage(e)))
  }, [])

  const pick = async (id: string | null) => {
    setBusy(id ?? 'auto')
    setError(null)
    try {
      actions.applyUser(await chooseTheme(id, meta.defaultTheme))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const def = state?.themes.find((t) => t.id === meta.defaultTheme)
  const card = (t: ThemeInfo) => {
    const active = selected === t.id
    const pct = t.requirement && t.progress != null ? Math.round((t.progress / t.requirement.count) * 100) : 100
    return (
      <li key={t.id}>
        <button
          type="button"
          className={`tg-card${active ? ' is-active' : ''}${t.unlocked ? '' : ' is-locked'}`}
          data-testid={`theme-${t.id}`}
          aria-pressed={active}
          disabled={!t.unlocked || busy !== null}
          onClick={() => void pick(t.id)}
        >
          <Preview id={t.id} />
          <span className="tg-name">
            {t.name}
            {active && <span className="tg-check" aria-label="In use">✓</span>}
          </span>
          {t.achievement && t.unlocked && (
            <span className="tg-badge" data-testid={`badge-${t.id}`}>{t.achievement.emoji} {t.achievement.title}</span>
          )}
          {t.granted && <span className="tg-req" data-testid={`theme-gift-${t.id}`}>🎁 Gift from staff</span>}
          {!t.unlocked && t.requirement && (
            <span className="tg-lock">
              {t.achievement && <span className="tg-badge is-locked" data-testid={`badge-${t.id}`}>{t.achievement.emoji} {t.achievement.title}</span>}
              <span className="tg-req">🔒 {t.requirement.label}</span>
              <span className="tg-bar" role="progressbar" aria-valuemin={0} aria-valuemax={t.requirement.count} aria-valuenow={t.progress ?? 0}>
                <span style={{ width: `${pct}%` }} />
              </span>
              <span className="tg-count">{t.progress ?? 0} / {t.requirement.count}{t.requirement.stat === 'all' ? ' achievements' : ''}</span>
            </span>
          )}
        </button>
      </li>
    )
  }

  return (
    <div className="stack-tight" data-testid="theme-gallery">
      <h4 className="settings-h2">Theme</h4>
      <p className="field-hint">Unlock more themes by chatting. Light or dark mode still follows the setting above.</p>
      {error && <div className="form-error">{error}</div>}
      <ul className="tg-grid">
        <li>
          <button
            type="button"
            className={`tg-card tg-auto${selected === null ? ' is-active' : ''}`}
            data-testid="theme-auto"
            aria-pressed={selected === null}
            disabled={busy !== null}
            onClick={() => void pick(null)}
          >
            <Preview id={meta.defaultTheme} />
            <span className="tg-name">
              Auto
              {selected === null && <span className="tg-check" aria-label="In use">✓</span>}
            </span>
            <span className="tg-req">Site default: {def?.name ?? 'Bubblegum'}</span>
          </button>
        </li>
        {state ? state.themes.map(card) : Array.from({ length: 6 }, (_, i) => <li key={i}><div className="tg-card tg-skel" /></li>)}
      </ul>
    </div>
  )
}
