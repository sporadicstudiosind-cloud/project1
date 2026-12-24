import { metaOnce } from '../../metaOnce'
import { useSyncExternalStore } from 'react'
import type { Conversation } from '../../types'

export type RegistrationMode = 'open' | 'invite' | 'closed'

/** Public server settings from GET /api/meta (branding, maintenance, registration). */
export interface ServerMeta {
  appName: string
  /** #rrggbb, or '' for the default accent. */
  accentColor: string
  welcomeMessage: string
  /** Palette for accounts set to Auto (owner setting). */
  defaultTheme: string
  maintenance: { on: boolean; message: string }
  registrationMode: RegistrationMode
  /** Display names of the AI providers that may receive message text (empty when moderation is off). */
  aiProviders: string[]
}

const BRAND_KEY = 'sillychat-brand'
const DEFAULT_NAME = 'SillyChat'
const HEX = /^#[0-9a-fA-F]{6}$/

function normalize(raw: unknown): ServerMeta {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const name = typeof r.appName === 'string' && r.appName.trim() ? r.appName.trim().slice(0, 40) : DEFAULT_NAME
  const accent = typeof r.accentColor === 'string' && HEX.test(r.accentColor) ? r.accentColor.toLowerCase() : ''
  const m = (r.maintenance && typeof r.maintenance === 'object' ? r.maintenance : {}) as Record<string, unknown>
  // Older servers only report registrationOpen.
  const registrationMode: RegistrationMode =
    r.registrationMode === 'invite' || r.registrationMode === 'closed' || r.registrationMode === 'open'
      ? r.registrationMode
      : r.registrationOpen === false
        ? 'closed'
        : 'open'
  return {
    appName: name,
    accentColor: accent,
    welcomeMessage: typeof r.welcomeMessage === 'string' ? r.welcomeMessage.slice(0, 500) : '',
    defaultTheme: typeof r.defaultTheme === 'string' && /^[a-z]{2,20}$/.test(r.defaultTheme) ? r.defaultTheme : 'bubblegum',
    maintenance: { on: m.on === true, message: typeof m.message === 'string' ? m.message : '' },
    registrationMode,
    aiProviders: Array.isArray(r.aiProviders) ? r.aiProviders.filter((x): x is string => typeof x === 'string').slice(0, 10) : [],
  }
}

/** Branding is cached per viewer so the title and accent are right before the first fetch returns. */
function readCachedBranding(): ServerMeta {
  try {
    const raw = localStorage.getItem(BRAND_KEY)
    if (raw) {
      const cached = normalize(JSON.parse(raw))
      // Maintenance is never cached: it must come from a live fetch.
      return { ...cached, maintenance: { on: false, message: '' } }
    }
  } catch {
    // Storage blocked or corrupt: fall back to defaults.
  }
  return normalize({})
}

let snapshot: ServerMeta = readCachedBranding()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getServerMeta(): ServerMeta {
  return snapshot
}

/** Live server settings. Re-renders when /api/meta changes. */
export function useServerMeta(): ServerMeta {
  return useSyncExternalStore(subscribe, getServerMeta)
}

/** Accent variables overridden by a custom accent. Bubbles, focus and selection follow through their aliases. */
const ACCENT_VARS = ['--accent-solid', '--accent-hover', '--accent-text', '--accent-tint', '--on-solid', '--accent-contrast']

/**
 * Sets the accent on :root from a single colour, deriving the hover, text, tint and on-fill variants.
 * Pass '' to restore the design-system accent.
 */
export function applyAccent(color: string): void {
  const style = document.documentElement.style
  for (const prop of ACCENT_VARS) style.removeProperty(prop)
  if (!color) return
  const on = readableOn(color)
  style.setProperty('--accent-solid', color)
  style.setProperty('--accent-hover', `color-mix(in srgb, ${color} 86%, #000)`)
  // Text needs a lighter tint in dark mode; light-dark() picks per theme.
  style.setProperty('--accent-text', `light-dark(${color}, color-mix(in srgb, ${color} 65%, #fff))`)
  style.setProperty('--accent-tint', `color-mix(in srgb, ${color} 16%, var(--surface))`)
  style.setProperty('--on-solid', on)
  style.setProperty('--accent-contrast', on)
}

/** Black or white, whichever reads better on the colour (WCAG relative luminance). */
export function readableOn(hex: string): '#000000' | '#ffffff' {
  const n = parseInt(hex.slice(1), 16)
  const channel = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const lum = 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  const onWhite = 1.05 / (lum + 0.05)
  const onBlack = (lum + 0.05) / 0.05
  return onWhite >= onBlack ? '#ffffff' : '#000000'
}

function commit(next: ServerMeta): void {
  const same = JSON.stringify(next) === JSON.stringify(snapshot)
  if (same) return
  snapshot = next
  try {
    localStorage.setItem(
      BRAND_KEY,
      JSON.stringify({
        appName: next.appName,
        accentColor: next.accentColor,
        welcomeMessage: next.welcomeMessage,
        registrationMode: next.registrationMode,
      }),
    )
  } catch {
    // Not cached; the next fetch fills it in.
  }
  applyAccent(next.accentColor)
  listeners.forEach((l) => l())
}

let asked = false // the first answer is the one the page already asked for
/** Fetches /api/meta and applies it. Resolves to the new settings, or null when the server is unreachable. */
export async function refreshServerMeta(): Promise<ServerMeta | null> {
  try {
    let raw: unknown
    if (asked) {
      const res = await fetch('/api/meta', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      if (!res.ok) return null
      raw = await res.json()
    } else { asked = true; raw = await metaOnce() }
    const next = normalize(raw)
    commit(next)
    return next
  } catch {
    return null
  }
}

/** Unread messages across conversations, excluding muted ones and those set to notify 'none'. */
export function totalUnread(conversations: Record<number, Conversation>): number {
  let total = 0
  for (const c of Object.values(conversations)) {
    const level = (c as Conversation & { notify?: string }).notify
    if (c.muted || level === 'none') continue
    total += c.unreadCount
  }
  return total
}

/** "(3) AppName" when there are unread messages, else "AppName". */
export function formatDocumentTitle(appName: string, unread: number): string {
  if (unread <= 0) return appName
  return `(${unread > 99 ? '99+' : unread}) ${appName}`
}

// Derive the cached accent's variables now, so they exist before the first /api/meta response.
applyAccent(snapshot.accentColor)
