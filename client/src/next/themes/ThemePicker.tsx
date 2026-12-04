import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Icon, Tabs, type MotionTier, type Scheme } from '../../ds'
import { api, errorMessage } from '../../api'
import { useResolvedTheme, useThemeSetting, type ThemeSetting } from '../../theme'
import type { ThemeInfo, ThemeState } from '../../palette'
import type { Me } from '../../types'
import { applyMotion, storedMotion } from './apply'
import { DEFAULT_THEME_ID, REGULAR_THEMES, ULTRA_THEMES, type ThemeDef } from './data'
import { maxGate, themeGate, useApplyTheme, useThemeState } from './state'
import { previewTokens } from './tokens'
import './themes.css'

export interface ThemePickerProps {
  /** The signed-in user (theme = null means Auto, which follows the server default). */
  me: Pick<Me, 'theme'>
  /** The server's default_theme admin setting. 1.5 launches on 'bubblegum' (OG). */
  defaultTheme?: string
  /** Called with the updated user after a successful save, so the app can refresh its copy. */
  onSaved?: (user: Me) => void
  /** Dev aid: skip the network and use this state; choices are applied but not saved. */
  demo?: { state: ThemeState; selected?: string }
}

const MODES: { id: ThemeSetting; label: string }[] = [{ id: 'system', label: 'System' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]

function Preview({ def, scheme, live }: { def: ThemeDef; scheme: Scheme; live: boolean }) {
  const style = useMemo(() => previewTokens(def.id, scheme) as CSSProperties, [def.id, scheme])
  return (
    <div className={`tp-preview${def.kind === 'ultra' ? ` tp-scene tp-scene--${def.scene}` : ''}${live ? ' is-live' : ''}`} style={style} aria-hidden="true">
      <i className="tp-glow tp-glow--1" /><i className="tp-glow tp-glow--2" />
      {def.kind === 'ultra' && <i className="tp-glow tp-glow--3" />}
      <div className="tp-chat">
        <span className="tp-bubble tp-them">hey you</span>
        <span className="tp-bubble tp-me">hi!</span>
        <span className="tp-compose"><b /><u /></span>
      </div>
    </div>
  )
}

function Card({ def, scheme, live, gate, active, busy, onPick }: {
  def: ThemeDef; scheme: Scheme; live: boolean; gate: ReturnType<typeof themeGate>; active: boolean; busy: boolean; onPick: () => void
}) {
  const info: ThemeInfo | null = gate.info
  const req = info?.requirement
  const locked = !gate.unlocked
  const pct = req && info?.progress != null ? Math.round((info.progress / req.count) * 100) : 0
  return (
    <li className="tp-item">
      <button type="button" className={`tp-card${active ? ' is-active' : ''}${locked ? ' is-locked' : ''}`} data-testid={`theme-${def.id}`}
        aria-pressed={active} disabled={locked || busy} onClick={onPick}>
        <Preview def={def} scheme={scheme} live={live} />
        <span className="tp-name">
          {def.name}
          {def.kind === 'ultra' && <span className="tp-tag">ULTRA</span>}
          {locked && <span className="tp-lock" aria-label="Locked"><Icon name="lock" size={14} /></span>}
          {active && <span className="tp-check" aria-label="In use"><Icon name="check" size={14} /></span>}
        </span>
        <span className="tp-blurb">{def.blurb}</span>
        {!locked && info?.achievement && <span className="tp-badge" data-testid={`badge-${def.id}`}>{info.achievement.emoji} {info.achievement.title}</span>}
        {!locked && gate.granted && <span className="tp-req" data-testid={`theme-gift-${def.id}`}>🎁 Gift from staff</span>}
        {locked && (
          <span className="tp-how">
            {info?.achievement && <span className="tp-badge is-locked" data-testid={`badge-${def.id}`}>{info.achievement.emoji} {info.achievement.title}</span>}
            <span className="tp-req">{req ? req.label : 'Locked'}{def.kind === 'ultra' ? ', or get a gift from staff' : ''}</span>
            {req && (
              <>
                <span className="tp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={req.count} aria-valuenow={info?.progress ?? 0}><span style={{ width: `${pct}%` }} /></span>
                <span className="tp-count">{info?.progress ?? 0} / {req.count}{req.stat === 'all' ? ' achievements' : ''}</span>
              </>
            )}
          </span>
        )}
      </button>
    </li>
  )
}

const MOTION_COPY: Record<MotionTier, string> = {
  lite: 'Minimal motion and solid surfaces. Easiest on battery and slow devices.',
  full: 'Smooth motion and adaptive glass.',
  max: 'Animations everywhere, the glassiest look, and live ULTRA scenes at full tilt.',
}

export function ThemePicker({ me, defaultTheme = DEFAULT_THEME_ID, onSaved, demo }: ThemePickerProps) {
  const { state, error } = useThemeState(demo?.state)
  const scheme = useResolvedTheme()
  const [mode, setMode] = useThemeSetting()
  const [chosen, setChosen] = useState<string | null | undefined>(demo?.selected)
  const [tier, setTier] = useState<MotionTier>(storedMotion)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const selected = chosen !== undefined ? chosen : me.theme ?? null
  const activeId = selected ?? defaultTheme
  useApplyTheme(activeId)

  const max = maxGate(state)
  // A MAX setting left over from a grant that was removed drops back to Full once the server has answered.
  useEffect(() => { if (state && tier === 'max' && !max.unlocked) { applyMotion('full'); setTier('full') } }, [state, tier, max.unlocked])
  const live = tier !== 'lite'

  const pick = async (id: string) => {
    setErr(null); setBusy(true)
    try {
      if (!demo) { const { user } = await api.updateMe({ theme: id }); onSaved?.(user) }
      setChosen(id)
    } catch (e) { setErr(errorMessage(e)) } finally { setBusy(false) }
  }
  const setMotion = (t: MotionTier) => { if (t === 'max' && !max.unlocked) return; applyMotion(t); setTier(t) }

  const grid = (list: ThemeDef[]) => (
    <ul className="tp-grid">
      {list.map((d) => <Card key={d.id} def={d} scheme={scheme} live={live} gate={themeGate(state, d.id)} active={activeId === d.id} busy={busy} onPick={() => void pick(d.id)} />)}
    </ul>
  )

  return (
    <div className="tp" data-testid="theme-picker">
      <section className="tp-controls ds-glass">
        <div className="tp-ctl">
          <div className="tp-ctl-head"><strong>Mode</strong><span>Light or dark, independent of the theme.</span></div>
          <Tabs aria-label="Colour mode" tabs={MODES.map((m) => ({ id: m.id, label: m.label }))} value={mode} onChange={(v) => setMode(v as ThemeSetting)} />
        </div>
        <div className="tp-ctl" data-testid="motion-tier">
          <div className="tp-ctl-head"><strong>Motion</strong><span>{MOTION_COPY[tier]}</span></div>
          <div className="tp-tiers" role="radiogroup" aria-label="Motion tier">
            {(['lite', 'full', 'max'] as MotionTier[]).map((t) => {
              const locked = t === 'max' && !max.unlocked
              return (
                <button key={t} type="button" role="radio" aria-checked={tier === t} aria-disabled={locked} data-testid={`motion-${t}`}
                  className={`tp-tier${tier === t ? ' is-on' : ''}${locked ? ' is-locked' : ''}`} onClick={() => setMotion(t)}>
                  {locked && <Icon name="lock" size={14} />}{t === 'lite' ? 'Lite' : t === 'full' ? 'Full' : 'MAX'}
                </button>
              )
            })}
          </div>
          {!max.unlocked && state && (
            <p className="tp-unlock">MAX unlocks when you earn every achievement{max.info?.progress != null && max.info.requirement ? ` (${max.info.progress} of ${max.info.requirement.count} so far)` : ''}, or when staff gift it to you.</p>
          )}
          {max.unlocked && max.granted && <p className="tp-unlock">🎁 MAX is a gift from staff.</p>}
        </div>
      </section>

      {(err || error) && <p className="tp-error" role="alert">{err ?? 'Could not load your unlocks. Showing free themes only.'}</p>}

      <h3 className="tp-h">Themes <small>{REGULAR_THEMES.length} to choose from, each with light and dark</small></h3>
      {grid(REGULAR_THEMES)}

      <h3 className="tp-h">ULTRA <small>Live scenes that react when you type and send. {live ? '' : 'Switch motion to Full or MAX to see them move.'}</small></h3>
      {grid(ULTRA_THEMES)}
    </div>
  )
}
