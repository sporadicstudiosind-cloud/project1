import { useSyncExternalStore } from 'react'
import { queuePrefsSync } from './prefsQueue' // ---- prefs ----

/** The theme on screen. */
export type Theme = 'light' | 'dark'
/** What the user picked. `system` follows the OS preference. */
export type ThemeSetting = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'sillychat-theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'
// Keep in step with the page background tokens in index.css.
const THEME_COLORS: Record<Theme, string> = { light: '#eef0f6', dark: '#0e1016' }

const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function readStored(): ThemeSetting {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    if (value === 'light' || value === 'dark') return value
  } catch {
    // Storage blocked: behave as System.
  }
  return 'system'
}

function systemTheme(): Theme {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
}

/** The theme actually on screen right now (follows the OS when the setting is System). */
export function currentTheme(): Theme {
  const attr = document.documentElement.dataset.theme
  if (attr === 'light' || attr === 'dark') return attr
  return systemTheme()
}

/** The stored choice: System, Light or Dark. */
export function getThemeSetting(): ThemeSetting {
  return readStored()
}

function syncThemeColor(setting: ThemeSetting): void {
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove())
  const add = (color: string, media?: string) => {
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    meta.content = color
    if (media) meta.media = media
    document.head.appendChild(meta)
  }
  if (setting === 'system') {
    add(THEME_COLORS.light, '(prefers-color-scheme: light)')
    add(THEME_COLORS.dark, DARK_QUERY)
  } else {
    add(THEME_COLORS[setting])
  }
}

function applyToDocument(setting: ThemeSetting): void {
  const root = document.documentElement
  // No attribute means "follow the system": index.css handles that through the media query.
  if (setting === 'system') delete root.dataset.theme
  else root.dataset.theme = setting
  syncThemeColor(setting)
}

/** Saves and applies the theme setting. Pass `system` to follow the OS again. */
export function setThemeSetting(setting: ThemeSetting): void {
  try {
    if (setting === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, setting)
  } catch {
    // Not persisted; still applied for this session.
  }
  markThemeSwitch()
  applyToDocument(setting)
  emit()
  queuePrefsSync({ mode: setting }) // ---- prefs ----
}

let switchTimer: number | undefined

/**
 * Briefly marks <html> so colours cross-fade after a user's theme change. Only the user's choice gets this:
 * initTheme (page load) and OS changes do not. The attribute is removed after the fade (see motion.css).
 */
function markThemeSwitch(): void {
  const root = document.documentElement
  root.dataset.themeSwitching = ''
  window.clearTimeout(switchTimer)
  switchTimer = window.setTimeout(() => {
    delete root.dataset.themeSwitching
  }, 260)
}

/** Sets an explicit light or dark theme. Kept for callers that predate the System option. */
export function applyTheme(theme: Theme): void {
  setThemeSetting(theme)
}

/** Call once before the first render: applies the stored choice and tracks OS changes. */
export function initTheme(): void {
  applyToDocument(readStored())
  if (typeof window.matchMedia === 'function') {
    window.matchMedia(DARK_QUERY).addEventListener('change', () => {
      // Only System mode changes with the OS; the theme-color meta tags follow through their media queries.
      if (readStored() === 'system') emit()
    })
  }
}

/** Stored choice plus a setter. Re-renders when the choice changes (for the Appearance settings). */
export function useThemeSetting(): [ThemeSetting, (setting: ThemeSetting) => void] {
  const setting = useSyncExternalStore(subscribe, readStored)
  return [setting, setThemeSetting]
}

/** The theme on screen. Re-renders when the setting or the OS preference changes. */
export function useResolvedTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme)
}
