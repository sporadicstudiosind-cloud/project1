import type { MotionTier, Scheme } from '../../ds'
import { ALL_TOKEN_NAMES, tokensFor } from './tokens'
import { DEFAULT_THEME_ID, THEME_BY_ID } from './data'
import { initScenes, syncScene } from './scenes'

const THEME_KEY = 'sillychat-next-theme'
const MOTION_KEY = 'sillychat-next-motion'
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
  const tokens = tokensFor(def.id, scheme)
  for (const n of ALL_TOKEN_NAMES) if (!(n in tokens)) root.style.removeProperty(n)
  for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v)
  if (def.kind === 'ultra' && def.scene) root.dataset.ultra = def.scene
  else delete root.dataset.ultra
  store.set(THEME_KEY, def.id)
  initScenes()
  syncScene()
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

/** Call before first render so the last theme and motion tier show with no flash. */
export function initAppearance(scheme: Scheme): void {
  applyMotion(storedMotion())
  applyTheme(storedThemeId(), scheme)
}
