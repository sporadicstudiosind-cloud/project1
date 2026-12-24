// Per-viewer display preferences (density, font size, reduced motion). Stored in localStorage, which is a
// per-browser convenience only. Theme lives in theme.ts. Importing this module applies the stored values once,
// so the page is styled correctly before the settings modal is ever opened.

import { queuePrefsSync } from '../../prefsQueue' // ---- prefs ----

export type Density = 'comfortable' | 'compact'
export type FontSize = 'S' | 'M' | 'L' | 'XL'
export interface Look { accent: string | null; bubble: 'round' | 'soft' | 'square'; font: 'default' | 'round' | 'serif' | 'mono' }

const KEY_DENSITY = 'sillychat-density'
const KEY_FONT_SIZE = 'sillychat-font-size'
const KEY_REDUCE_MOTION = 'sillychat-reduce-motion'

/** Multipliers for --font-scale. Applied with CSS zoom on the app shell (see settings.css). */
export const FONT_SCALE: Record<FontSize, number> = { S: 0.92, M: 1, L: 1.15, XL: 1.3 }

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null // Storage blocked: fall back to defaults.
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Not persisted; still applied for this session.
  }
}

export function getDensity(): Density {
  return readStored(KEY_DENSITY) === 'compact' ? 'compact' : 'comfortable'
}

export function getFontSize(): FontSize {
  const v = readStored(KEY_FONT_SIZE)
  return v === 'S' || v === 'L' || v === 'XL' ? v : 'M'
}

const KEY_LOOK = 'sillychat-look'
export const DEFAULT_LOOK: Look = { accent: null, bubble: 'round', font: 'default' }
export function getLook(): Look {
  try {
    const v = JSON.parse(readStored(KEY_LOOK) ?? '{}') as Partial<Look>
    return {
      accent: typeof v.accent === 'string' && /^#[0-9a-f]{6}$/.test(v.accent) ? v.accent : null,
      bubble: v.bubble === 'soft' || v.bubble === 'square' ? v.bubble : 'round',
      font: v.font === 'round' || v.font === 'serif' || v.font === 'mono' ? v.font : 'default',
    }
  } catch { return DEFAULT_LOOK }
}
/** Accent, bubble shape and lettering. The theme code repaints on 'sillychat:look'. */
export function setLook(patch: Partial<Look>): void {
  writeStored(KEY_LOOK, JSON.stringify({ ...getLook(), ...patch }))
  applyAppearance()
  if ('accent' in patch) window.dispatchEvent(new Event('sillychat:look'))
  queuePrefsSync(patch) // ---- prefs ----
}

/** null = follow the operating system's reduced-motion setting. */
export function getReduceMotionPref(): boolean | null {
  const v = readStored(KEY_REDUCE_MOTION)
  if (v === 'on') return true
  if (v === 'off') return false
  return null
}

export function systemPrefersReducedMotion(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function effectiveReduceMotion(): boolean {
  const pref = getReduceMotionPref()
  return pref ?? systemPrefersReducedMotion()
}

/** Writes the current preferences onto <html> as data attributes and --font-scale. */
export function applyAppearance(): void {
  const root = document.documentElement
  root.dataset.density = getDensity()
  const size = getFontSize()
  root.dataset.fontSize = size
  root.style.setProperty('--font-scale', String(FONT_SCALE[size]))
  const look = getLook()
  root.dataset.bubble = look.bubble
  root.dataset.face = look.font
  root.dataset.reduceMotion = effectiveReduceMotion() ? 'true' : 'false'
}

export function setDensity(density: Density): void {
  writeStored(KEY_DENSITY, density)
  applyAppearance()
  queuePrefsSync({ density }) // ---- prefs ----
}

export function setFontSize(size: FontSize): void {
  writeStored(KEY_FONT_SIZE, size)
  applyAppearance()
  queuePrefsSync({ fontSize: size }) // ---- prefs ----
}

export function setReduceMotionPref(value: boolean | null): void {
  writeStored(KEY_REDUCE_MOTION, value === null ? null : value ? 'on' : 'off')
  applyAppearance()
  queuePrefsSync({ reduceMotion: value }) // ---- prefs ----
}

let listening = false

/** Keeps data-reduce-motion in step with the OS setting while the preference is unset. */
function listenForSystemMotion(): void {
  if (listening || typeof window.matchMedia !== 'function') return
  listening = true
  try {
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => applyAppearance())
  } catch {
    // Older browsers without addEventListener on MediaQueryList: the attribute updates on next load.
  }
}

try {
  applyAppearance()
  listenForSystemMotion()
} catch {
  // No DOM (e.g. a test environment): nothing to apply.
}
