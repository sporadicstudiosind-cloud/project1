import type { MotionTier, Scheme } from '../../ds'
import { ALL_TOKEN_NAMES, tokensFor } from './tokens'
import { DEFAULT_THEME_ID, THEME_BY_ID } from './data'
import { getLook } from '../../components/settings/appearance'
import { currentTheme } from '../../theme'
import { initScenes, invalidateSceneColors, syncScene, type SceneKind } from './scenes'

const THEME_KEY = 'sillychat-next-theme'
const MOTION_KEY = 'sillychat-next-motion'
const ULTRA_KEY = 'sillychat-next-ultra'
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* storage blocked */ } },
}

/**
 * Puts a theme on <html>: sets data-scheme, writes the colour-token overrides as inline custom properties
 * (inline beats the [data-scheme] blocks in ds/tokens.css) and starts or stops the ULTRA scene.
 * Unknown ids fall back to the default OG theme.
 */
export function applyTheme(id: string | null | undefined, scheme: Scheme): void {
  const root = document.documentElement
  const def = THEME_BY_ID[id ?? ''] ?? THEME_BY_ID[DEFAULT_THEME_ID]
  root.dataset.scheme = scheme
  root.dataset.nextTheme = def.id
  // ULTRA is an effect layered over a colour theme. A legacy ULTRA theme id (1.4 'ultra') keeps its scene on OG colours.
  const colorId = def.kind === 'ultra' ? DEFAULT_THEME_ID : def.id
  const tokens = tokensFor(colorId, scheme, getLook().accent)
  for (const n of ALL_TOKEN_NAMES) if (!(n in tokens)) root.style.removeProperty(n)
  for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v)
  store.set(THEME_KEY, def.id)
  syncUltra(def.kind === 'ultra' ? def.scene : undefined)
}

export type UltraFx = SceneKind | 'off'
const ULTRA_FX: UltraFx[] = ['off', 'liquid', 'aurora', 'particles', 'parallax']
export function storedUltra(): UltraFx {
  const v = store.get(ULTRA_KEY) as UltraFx | null
  return v && ULTRA_FX.includes(v) ? v : 'off'
}
function syncUltra(legacy?: SceneKind): void {
  const root = document.documentElement
  const fx = legacy ?? storedUltra()
  if (fx !== 'off') { root.dataset.ultra = fx } else delete root.dataset.ultra
  invalidateSceneColors()
  initScenes()
  syncScene()
}
/** Turns the ULTRA effect on (one of the live scenes) or off. Kept per device, on top of whichever colour theme is in use. */
export function applyUltra(fx: UltraFx): void {
  store.set(ULTRA_KEY, fx)
  const def = THEME_BY_ID[document.documentElement.dataset.nextTheme ?? '']
  syncUltra(def?.kind === 'ultra' ? def.scene : undefined)
  window.dispatchEvent(new Event('sillychat:ultra'))
}

/** Sets Lite / Full / MAX on <html data-motion>. The ds tokens and the ULTRA scenes both follow it. */
export function applyMotion(tier: MotionTier): void {
  const t: MotionTier = tier === 'lite' || tier === 'max' ? tier : 'full'
  document.documentElement.dataset.motion = t
  store.set(MOTION_KEY, t)
  window.dispatchEvent(new Event('sillychat:motion'))
}

export function storedMotion(): MotionTier {
  const v = store.get(MOTION_KEY)
  return v === 'lite' || v === 'max' ? v : 'full'
}
export const storedThemeId = (): string => store.get(THEME_KEY) || DEFAULT_THEME_ID

// A new accent repaints at once (settings, sign-up, or the account's look arriving).
window.addEventListener('sillychat:look', () => applyTheme(storedThemeId(), currentTheme()))

/** Call before first render so the last theme and motion tier show with no flash. */
export function initAppearance(scheme: Scheme): void {
  applyMotion(storedMotion())
  applyTheme(storedThemeId(), scheme)
}
