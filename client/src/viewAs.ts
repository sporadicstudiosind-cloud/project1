import { useSyncExternalStore } from 'react'
import { req } from './api'
import { store } from './store'
import { resetReferrals, ensureReferrals } from './invite'
import { resetLoot } from './loot'
import { setPrefsSyncEnabled } from './prefsQueue'
import { applyAccountPrefs } from './prefsSync'
import { DEFAULT_LOOK } from './components/settings/appearance'
import { onViewed, setViewed, viewed } from './viewAsState'
import type { Conversation, Me } from './types'

// ---- view as ---- Look at the app as someone else: their chats, Home, settings, notifications and shop. Read-only: api.ts
// refuses every change, and the server does too (worker/src/view-as.ts). Chats open through the logged spectate endpoint.
// Exiting reloads the page, which restores the real session and this device's own look.
export const viewAsActive = () => viewed() !== null
export const viewAsUser = viewed
export function useViewAs(): Me | null {
  return useSyncExternalStore(onViewed, viewed)
}

/** Things kept in memory about me that must be asked again as them (next-ui modules add theirs). */
const forget = new Set<() => void>([resetReferrals, resetLoot])
export const onViewAsStart = (f: () => void) => { forget.add(f) }

/** Their colours and backgrounds land in this device's storage while viewing; put mine back on the way out. */
function keepMyLook() {
  let mine: [string, string][] = []
  try { mine = Object.entries({ ...localStorage }) } catch { return }
  window.addEventListener('pagehide', () => {
    try {
      const had = new Set(mine.map(([k]) => k))
      for (const k of Object.keys({ ...localStorage })) if (!had.has(k)) localStorage.removeItem(k)
      for (const [k, v] of mine) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v)
    } catch { /* storage blocked */ }
  }, { once: true })
}

export async function startViewAs(userId: number): Promise<void> {
  const r = await req<{ user: Me; conversations: Conversation[]; full?: boolean }>('GET', `/admin/conversations/view-as/${userId}`)
  if (!viewAsActive()) keepMyLook()
  applyAccountPrefs({ mode: 'system', chatBg: 'none', density: 'comfortable', fontSize: 'M', ...DEFAULT_LOOK, ...r.user.prefs })
  setPrefsSyncEnabled(false) // nothing of theirs is saved to my account
  store.dispatch({ type: 'spectateEnd' })
  store.dispatch({ type: 'setActive', id: null })
  setViewed(r.user, !!r.full)
  forget.forEach((f) => f())
  store.dispatch({ type: 'blockedIds', ids: [] })
  store.dispatch({ type: 'me', me: r.user })
  store.dispatch({ type: 'conversations', list: r.conversations })
  void ensureReferrals().catch(() => {})
}

export function exitViewAs(): void {
  window.location.reload()
}

export const VIEW_AS_EVENT = 'sillychat:viewas'
/** From the admin console: App closes the console, then starts view-as. */
export function requestViewAs(userId: number): void {
  window.dispatchEvent(new CustomEvent<number>(VIEW_AS_EVENT, { detail: userId }))
}
