import { useSyncExternalStore } from 'react'
import { DEFAULT_TONE, isTone, playNotificationSound, setSoundTone, type SoundTone } from './sound'

/**
 * Client-side notification preferences (per browser, localStorage). Every storage access is
 * wrapped: private windows, blocked site data or a corrupt value fall back to the defaults and
 * the in-memory copy still works for the session.
 */

export interface DndSchedule {
  enabled: boolean
  /** 24-hour local time, 'HH:MM'. A window may cross midnight (22:00 to 07:00). */
  from: string
  /** Exclusive end of the window. */
  to: string
}

export interface NotifSettings {
  /** Show desktop (OS) notifications while the app is in the background. Browser permission still applies. */
  desktop: boolean
  /** In-app pop-up when a message arrives in another chat while SillyChat is open. */
  inApp: boolean
  /** Play the chime for incoming messages. */
  sound: boolean
  /** 0..1. 0 is silent. */
  volume: number
  /** Which notification sound plays. */
  tone: SoundTone
  /** Only mentions notify, in every conversation (on top of each conversation's own level). */
  mentionsOnlyGlobal: boolean
  dnd: DndSchedule
  /** Show message text in notifications. When off, notifications say "New message". */
  previews: boolean
  // ---- emoji ---- Words that notify like a mention (case-insensitive, whole word). At most KEYWORD_MAX.
  keywords: string[]
}

export type NotifSettingsPatch = Partial<Omit<NotifSettings, 'dnd'>> & { dnd?: Partial<DndSchedule> }

export const NOTIF_SETTINGS_KEY = 'sillychat:notif-settings'

export const DEFAULT_NOTIF_SETTINGS: NotifSettings = {
  desktop: true,
  inApp: true,
  sound: true,
  volume: 0.6,
  tone: DEFAULT_TONE,
  mentionsOnlyGlobal: false,
  dnd: { enabled: false, from: '22:00', to: '07:00' },
  previews: true,
  keywords: [],
}

// ---- emoji ----
export const KEYWORD_MAX = 20
export const KEYWORD_MAX_LENGTH = 40

/** Trims, drops empties and case-insensitive duplicates, clips lengths, and keeps the first KEYWORD_MAX. */
export function sanitizeKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const word = item.trim().slice(0, KEYWORD_MAX_LENGTH)
    const key = word.toLowerCase()
    if (!word || seen.has(key)) continue
    seen.add(key)
    out.push(word)
    if (out.length >= KEYWORD_MAX) break
  }
  return out
}

/** "alice, bob ,," -> ['alice', 'bob'] */
export function parseKeywords(text: string): string[] {
  return sanitizeKeywords(text.split(','))
}
// ---- end emoji ----

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isValidTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value)
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

/** Coerces any stored or patched value into a valid settings object. Unknown fields are dropped. */
function sanitize(raw: unknown): NotifSettings {
  const r: Record<string, unknown> = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const dndRaw: Record<string, unknown> = r.dnd && typeof r.dnd === 'object' ? (r.dnd as Record<string, unknown>) : {}
  const d = DEFAULT_NOTIF_SETTINGS
  return {
    desktop: typeof r.desktop === 'boolean' ? r.desktop : d.desktop,
    inApp: typeof r.inApp === 'boolean' ? r.inApp : d.inApp,
    sound: typeof r.sound === 'boolean' ? r.sound : d.sound,
    volume: typeof r.volume === 'number' && Number.isFinite(r.volume) ? clamp01(r.volume) : d.volume,
    tone: isTone(r.tone) ? r.tone : d.tone,
    mentionsOnlyGlobal: typeof r.mentionsOnlyGlobal === 'boolean' ? r.mentionsOnlyGlobal : d.mentionsOnlyGlobal,
    dnd: {
      enabled: typeof dndRaw.enabled === 'boolean' ? dndRaw.enabled : d.dnd.enabled,
      from: isValidTime(dndRaw.from) ? dndRaw.from : d.dnd.from,
      to: isValidTime(dndRaw.to) ? dndRaw.to : d.dnd.to,
    },
    previews: typeof r.previews === 'boolean' ? r.previews : d.previews,
    keywords: sanitizeKeywords(r.keywords), // ---- emoji ----
  }
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    // Accessing localStorage can throw (blocked site data, sandboxed frames).
    return null
  }
}

function loadFromStorage(): NotifSettings {
  try {
    const raw = storage()?.getItem(NOTIF_SETTINGS_KEY)
    return sanitize(raw ? JSON.parse(raw) : null)
  } catch {
    return sanitize(null)
  }
}

let current: NotifSettings | null = null
const listeners = new Set<() => void>()

function snapshot(): NotifSettings {
  if (!current) { current = loadFromStorage(); setSoundTone(current.tone) }
  return current
}

function emit(): void {
  listeners.forEach((l) => l())
}

export function getNotifSettings(): NotifSettings {
  return snapshot()
}

/** Merges a patch, persists it, and notifies subscribers. Returns the stored settings. */
export function setNotifSettings(patch: NotifSettingsPatch): NotifSettings {
  const prev = snapshot()
  const next = sanitize({ ...prev, ...patch, dnd: { ...prev.dnd, ...(patch.dnd ?? {}) } })
  if (JSON.stringify(next) === JSON.stringify(prev)) return prev
  current = next
  setSoundTone(next.tone)
  try {
    storage()?.setItem(NOTIF_SETTINGS_KEY, JSON.stringify(next))
  } catch {
    // Quota or blocked storage: the change still applies for this session.
  }
  emit()
  if (prev.sound !== next.sound) tellServiceWorker(next.sound)
  return next
}

/** Mirrors the sound switch to the service worker so push notifications follow it too. */
export function tellServiceWorker(on = snapshot().sound): void {
  try {
    navigator.serviceWorker?.ready.then((r) => r.active?.postMessage({ type: 'sillychat:sound', on })).catch(() => {})
  } catch {
    // No service worker support: nothing to sync.
  }
}

export function subscribeNotifSettings(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** React hook. Re-renders when any notification setting changes (including from another tab). */
export function useNotifSettings(): NotifSettings {
  return useSyncExternalStore(subscribeNotifSettings, getNotifSettings, getNotifSettings)
}

/** Plays the chime once so the user can hear the current volume. Ignores the rate limit and the sound toggle. */
export function playTestSound(): boolean {
  setSoundTone(snapshot().tone)
  return playNotificationSound(snapshot().volume, { force: true })
}

// Keep other tabs in step with a change made here.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== NOTIF_SETTINGS_KEY) return
    current = loadFromStorage()
    setSoundTone(current.tone)
    emit()
  })
}
