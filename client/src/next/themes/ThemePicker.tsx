import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Icon, Tabs, type MotionTier, type Scheme } from '../../ds'
import { api, errorMessage } from '../../api'
import { buyTheme, ensureReferrals, useReferrals } from '../../invite'
import { confirmDialog, toast } from '../../ui'
import { useResolvedTheme, useThemeSetting, type ThemeSetting } from '../../theme'
import type { ThemeInfo, ThemeState } from '../../palette'
import type { Me } from '../../types'
import { applyMotion, applyUltra, storedMotion, storedUltra, type UltraFx } from './apply'
import { DEFAULT_THEME_ID, REGULAR_THEMES, ULTRA_THEMES, themeDef, type ThemeDef } from './data'
import { loadThemeState, maxGate, sceneGate, themeGate, useApplyTheme, useThemeState } from './state'
import { previewTokens } from './tokens'
import { LookPicker } from './LookPicker'
import './themes.css'

export interface ThemePickerProps {
  /** The signed-in user (theme = null means Auto, which follows the server default). */
  me: Pick<Me, 'theme'>
  /** The server's default_theme admin setting. 1.5 launches on 'bubblegum' (OG). */
  defaultTheme?: string
  /** Called with the updated user after a successful save, so the app can refresh its copy. */
  onSaved?: (user: Me) => void
  /** More look settings, shown above the theme cards. */
  extras?: ReactNode
  /** Dev aid: skip the network and use this state; choices are applied but not saved. */
  demo?: { state: ThemeState; selected?: string }
}

const MODES: { id: ThemeSetting; label: string }[] = [{ id: 'system', label: 'System' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]

function Preview({ def, scheme, live, colorId }: { def: ThemeDef; scheme: Scheme; live: boolean; colorId?: string }) {
  const cid = colorId ?? def.id
  const style = useMemo(() => previewTokens(cid, scheme) as CSSProperties, [cid, scheme])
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

function Card({ def, scheme, live, gate, active, busy, credits, onPick, onBuy }: {
  credits: number | null; onBuy: () => void
  def: ThemeDef; scheme: Scheme; live: boolean; gate: ReturnType<typeof themeGate>; active: boolean; busy: boolean; onPick: () => void
}) {
  const info: ThemeInfo | null = gate.info
  const req = info?.requirement
  const locked = !gate.unlocked
  const price = info?.price ?? null
  const shop = req?.stat === 'shop'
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
            <span className="tp-req">{shop ? 'Only in the shop' : req ? req.label : 'Locked'}{def.kind === 'ultra' ? ', or get a gift from staff' : ''}</span>
            {req && !shop && (
              <>
                <span className="tp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={req.count} aria-valuenow={info?.progress ?? 0}><span style={{ width: `${pct}%` }} /></span>
                <span className="tp-count">{info?.progress ?? 0} / {req.count}{req.stat === 'all' ? ' achievements' : ''}</span>
              </>
            )}
          </span>
        )}
      </button>
      {locked && price !== null && credits !== null && (
        <button type="button" className="tp-buy" data-testid={`theme-buy-${def.id}`} disabled={busy || credits < price} onClick={onBuy}>
          {credits < price ? `${price} credits` : `Get for ${price} credits`}
        </button>
      )}
    </li>
  )
}

function EffectCard({ def, colorId, scheme, live, gate, active, busy, credits = null, onPick, onBuy }: {
  def: ThemeDef | null; colorId: string; scheme: Scheme; live: boolean; gate?: ReturnType<typeof themeGate>; active: boolean; busy?: boolean; credits?: number | null; onPick: () => void; onBuy?: (price: number) => void
}) {
  const base = themeDef(colorId)
  const locked = !!gate && !gate.unlocked
  const price = gate?.info?.price ?? null
  return (
    <li className="tp-item">
      <button type="button" className={`tp-card${active ? ' is-active' : ''}${locked ? ' is-locked' : ''}`} data-testid={`ultra-${def?.scene ?? 'off'}`}
        aria-pressed={active} disabled={locked} onClick={onPick}>
        <Preview def={def ?? base} colorId={colorId} scheme={scheme} live={live} />
        <span className="tp-name">
          {def ? def.name : 'Off'}
          {def && <span className="tp-tag">ULTRA</span>}
          {locked && <span className="tp-lock" aria-label="Locked"><Icon name="lock" size={14} /></span>}
          {active && <span className="tp-check" aria-label="In use"><Icon name="check" size={14} /></span>}
        </span>
        <span className="tp-blurb">{def ? def.blurb : 'Just your theme, no live scene.'}</span>
        {gate?.unlocked && gate.granted && <span className="tp-req">🎁 Gift from staff</span>}
      </button>
      {locked && price !== null && credits !== null && (
        <button type="button" className="tp-buy" data-testid={`ultra-buy-${def!.scene}`} disabled={busy || credits < price} onClick={() => onBuy?.(price)}>
          {credits < price ? `${price.toLocaleString()} credits` : `Get for ${price.toLocaleString()} credits`}
        </button>
      )}
    </li>
  )
}

const MOTION_COPY: Record<MotionTier, string> = {
  lite: 'Minimal motion and solid surfaces. Easiest on battery and slow devices.',
  full: 'Smooth motion and adaptive glass.',
  max: 'MAX graphics: animations everywhere, the glassiest look, shimmering bubbles and ULTRA scenes at full tilt.',
}

export function ThemePicker({ me, defaultTheme = DEFAULT_THEME_ID, onSaved, extras, demo }: ThemePickerProps) {
  const { state, error } = useThemeState(demo?.state)
  const wallet = useReferrals()
  useEffect(() => { if (!demo) ensureReferrals().catch(() => undefined) }, [demo])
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
  const [fx, setFx] = useState<UltraFx>(storedUltra)
  useEffect(() => { if (state && fx !== 'off' && !sceneGate(state, fx).unlocked) { applyUltra('off'); setFx('off') } }, [state, fx])
  // Colours always come from a regular theme; a legacy ULTRA theme id shows as OG.
  const colorId = themeDef(activeId).kind === 'ultra' ? DEFAULT_THEME_ID : activeId
  const pickFx = (v: UltraFx) => {
    if (v !== 'off' && !sceneGate(state, v).unlocked) return
    putFx(v)
  }
  const putFx = (v: UltraFx) => {
    applyUltra(v); setFx(v); savePref({ ultra: v })
    if (themeDef(activeId).kind === 'ultra') void pick(DEFAULT_THEME_ID)
  }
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
  // Graphics level and ULTRA effect also save to the account (prefs), so other devices pick them up.
  const savePref = (prefs: { motion?: MotionTier; ultra?: UltraFx }) => { if (demo) return; api.updateMe({ prefs }).then(({ user }) => onSaved?.(user), () => undefined) }
  const setMotion = (t: MotionTier) => { if (t === 'max' && !max.unlocked) return; applyMotion(t); setTier(t); savePref({ motion: t }) }

  const buy = async (d: ThemeDef, price: number) => {
    if (!(await confirmDialog({ title: `Get ${d.name} for ${price} credits?`, body: 'It is yours to keep and switches on right away.', confirmLabel: 'Get it' }))) return
    setErr(null); setBusy(true)
    try { await buyTheme(d.id); await loadThemeState(true) } catch (e) { setErr(errorMessage(e)); setBusy(false); return }
    toast.success(`${d.name} is yours`)
    if (d.kind === 'ultra') { putFx(d.scene!); setBusy(false) } else await pick(d.id)
  }
  const mine = REGULAR_THEMES.filter((d) => themeGate(state, d.id).unlocked)
  const locked = REGULAR_THEMES.filter((d) => !mine.includes(d))
  const shopFirst = [...locked].sort((a, b) => Number(themeGate(state, b.id).info?.requirement?.stat === 'shop') - Number(themeGate(state, a.id).info?.requirement?.stat === 'shop'))

  const grid = (list: ThemeDef[]) => (
    <ul className="tp-grid">
      {list.map((d) => <Card key={d.id} def={d} scheme={scheme} live={live} gate={themeGate(state, d.id)} active={colorId === d.id} busy={busy} onPick={() => void pick(d.id)}
        credits={wallet?.credits ?? null} onBuy={() => void buy(d, themeGate(state, d.id).info?.price ?? 0)} />)}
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
          <div className="tp-ctl-head"><strong>Graphics</strong><span>{MOTION_COPY[tier]}</span></div>
          <div className="tp-tiers" role="radiogroup" aria-label="Graphics level">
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
            <p className="tp-unlock">MAX comes with any ULTRA effect. Get one below.</p>
          )}
          {max.unlocked && max.granted && <p className="tp-unlock">🎁 MAX is a gift from staff.</p>}
        </div>
      </section>

      <LookPicker />
      {extras}

      {(err || error) && <p className="tp-error" role="alert">{err ?? 'Could not load your unlocks. Showing free themes only.'}</p>}

      <h3 className="tp-h">Your themes <small>{mine.length} of {REGULAR_THEMES.length}, each with light and dark</small></h3>
      {grid(mine)}
      {shopFirst.length > 0 && (
        <>
          <h3 className="tp-h">Get more themes <small>Earn them by chatting, or spend credits{wallet ? <>. You have <b data-testid="theme-credits">{wallet.credits}</b></> : null}</small></h3>
          {grid(shopFirst)}
        </>
      )}

      <h3 className="tp-h">ULTRA effects <small>A live scene layered over any theme above, in that theme's colours. It reacts when you type and send. {live ? '' : 'Switch Graphics to Full or MAX to see it move.'}</small></h3>
      {state && wallet && ULTRA_THEMES.some((d) => !themeGate(state, d.id).unlocked) && <p className="tp-unlock">Each effect is bought once and yours to keep. You have {wallet.credits.toLocaleString()} credits. Any of them also unlocks MAX graphics.</p>}
      <ul className="tp-grid" data-testid="ultra-effects">
        <EffectCard def={null} colorId={colorId} scheme={scheme} live={live} active={fx === 'off' && themeDef(activeId).kind !== 'ultra'} onPick={() => pickFx('off')} />
        {ULTRA_THEMES.map((d) => (
          <EffectCard key={d.id} def={d} colorId={colorId} scheme={scheme} live={live} gate={themeGate(state, d.id)} busy={busy} credits={wallet?.credits ?? null} onBuy={(price) => void buy(d, price)}
            active={fx === d.scene || (themeDef(activeId).kind === 'ultra' && themeDef(activeId).scene === d.scene)} onPick={() => pickFx(d.scene!)} />
        ))}
      </ul>
    </div>
  )
}
