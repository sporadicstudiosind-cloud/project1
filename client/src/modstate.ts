import { viewed } from './viewAsState'
import { useSyncExternalStore } from 'react'
import { actions } from './actions'
import { socket } from './socket'
import { store } from './store'
import type { Flag, Me } from './types'

// Module-level state for the moderation features: the admin shield badge, the
// announcement banner and the forced-logout notice for banned accounts.

// ---- admin badge: count of moderation:flag events since the console was last opened ----
let flagBadge = 0
const badgeListeners = new Set<() => void>()
const flagListeners = new Set<(flag: Flag) => void>()

function emitBadge(): void {
  badgeListeners.forEach((l) => l())
}

export function getFlagBadge(): number {
  return flagBadge
}

export function subscribeFlagBadge(listener: () => void): () => void {
  badgeListeners.add(listener)
  return () => {
    badgeListeners.delete(listener)
  }
}

export function useFlagBadge(): number {
  return useSyncExternalStore(subscribeFlagBadge, getFlagBadge)
}

export function markFlagsSeen(): void {
  if (flagBadge === 0) return
  flagBadge = 0
  emitBadge()
}

/** Fires for every live moderation:flag event (the moderation and dashboard tabs refetch on it). */
export function onFlagEvent(listener: (flag: Flag) => void): () => void {
  flagListeners.add(listener)
  return () => {
    flagListeners.delete(listener)
  }
}

// ---- announcement ----
let announcement = ''
const announcementListeners = new Set<() => void>()

export function getAnnouncement(): string {
  return announcement
}

export function useAnnouncement(): string {
  return useSyncExternalStore(subscribeAnnouncement, getAnnouncement)
}

export function setAnnouncement(text: string): void {
  if (text === announcement) return
  announcement = text
  announcementListeners.forEach((l) => l())
}

export function subscribeAnnouncement(listener: () => void): () => void {
  announcementListeners.add(listener)
  return () => {
    announcementListeners.delete(listener)
  }
}

const DISMISS_KEY = 'sc_dismissed_announcement'

/** The announcement text the viewer last dismissed (per browser). */
export function readDismissedAnnouncement(): string {
  try {
    return window.localStorage.getItem(DISMISS_KEY) ?? ''
  } catch {
    return ''
  }
}

export function writeDismissedAnnouncement(text: string): void {
  try {
    window.localStorage.setItem(DISMISS_KEY, text)
  } catch {
    // Storage may be blocked; the banner simply reappears next load.
  }
}

// ---- banned accounts ----
const BANNED_MESSAGE = 'This account has been banned'
let banNotice: string | null = null

/** Forces a local logout for a banned account and remembers the notice for the auth page. */
export function handleBanned(message: string = BANNED_MESSAGE): void {
  if (!store.getState().me) return
  banNotice = message
  store.dispatch({ type: 'me', me: null })
}

/** Returns and clears the pending ban notice (read once by the auth page on mount). */
export function takeBanNotice(): string | null {
  const notice = banNotice
  banNotice = null
  return notice
}

// ---- socket wiring (called from realtime.ts while authenticated) ----
export function bindModerationRealtime(): () => void {
  const onFlag = (flag: Flag) => {
    flagBadge += 1
    emitBadge()
    flagListeners.forEach((l) => l(flag))
  }

  const onAnnouncement = (payload: { text?: string } | null) => setAnnouncement(payload?.text ?? '')

  const onAccount = (payload: Partial<Me> & { banned?: boolean; bannedAt?: number | null }) => {
    if (viewed() && !payload.banned && !payload.bannedAt) return // about me, not the person I am viewing as
    if (payload.banned || payload.bannedAt) {
      handleBanned(BANNED_MESSAGE)
      return
    }
    const me = store.getState().me
    if (me) store.dispatch({ type: 'me', me: { ...me, ...payload } as Me })
    // A new rank opens or closes #court and #mods: fetch the chat list again.
    if (me && payload.role && payload.role !== me.role) void actions.refreshConversations().catch(() => {})
  }

  // The server drops a banned account's sockets with reason "io server disconnect" (no auto-reconnect).
  // Probe /auth/me so the ban takes effect now; the 403 is handled by api.ts (handleBanned).
  const onDisconnect = (reason: string) => {
    if (reason !== 'io server disconnect') return
    void fetch('/api/auth/me', { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (res.status !== 403) return
        const data: unknown = await res.json().catch(() => null)
        if (data && typeof data === 'object' && 'error' in data && data.error === BANNED_MESSAGE) handleBanned(BANNED_MESSAGE)
      })
      .catch(() => {
        // Offline: the next API call or reconnect will surface the ban.
      })
  }

  socket.on('moderation:flag', onFlag)
  socket.on('announcement', onAnnouncement)
  socket.on('account:updated', onAccount)
  socket.on('disconnect', onDisconnect)

  return () => {
    socket.off('moderation:flag', onFlag)
    socket.off('announcement', onAnnouncement)
    socket.off('account:updated', onAccount)
    socket.off('disconnect', onDisconnect)
  }
}
