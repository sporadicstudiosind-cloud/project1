// Per-viewer display preferences (density, font size, reduced motion). Stored in localStorage, which is a
// per-browser convenience only. Theme lives in theme.ts. Importing this module applies the stored values once,
// so the page is styled correctly before the settings modal is ever opened.

import { queuePrefsSync } from '../../prefsQueue' // ---- prefs ----

export type Density = 'comfortable' | 'compact'
export type FontSize = 'S' | 'M' | 'L'

const KEY_DENSITY = 'sillychat-density'
const KEY_FONT_SIZE = 'sillychat-font-size'
const KEY_REDUCE_MOTION = 'sillychat-reduce-motion'

/** Multipliers for --font-scale. Applied with CSS zoom on the app shell (see settings.css). */
export const FONT_SCALE: Record<FontSize, number> = { S: 0.92, M: 1, L: 1.15 }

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
  return v === 'S' || v === 'L' ? v : 'M'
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
