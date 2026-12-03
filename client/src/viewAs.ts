import { useSyncExternalStore } from 'react'
import { req } from './api'
import { store } from './store'
import type { Conversation, Me } from './types'

// ---- view as ---- Read-only impersonation for owner/admin: the whole UI swaps to the target's Me and sidebar.
// Chats open through the audited spectate endpoint. Exiting reloads the page, which restores the real session.
let viewing: Me | null = null
const subs = new Set<() => void>()

export const viewAsActive = () => viewing !== null
export const viewAsUser = () => viewing
export function useViewAs(): Me | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => viewing)
}

export async function startViewAs(userId: number): Promise<void> {
  const r = await req<{ user: Me; conversations: Conversation[] }>('GET', `/admin/conversations/view-as/${userId}`)
  store.dispatch({ type: 'spectateEnd' })
  store.dispatch({ type: 'setActive', id: null })
  viewing = r.user
  store.dispatch({ type: 'me', me: r.user })
  store.dispatch({ type: 'conversations', list: r.conversations })
  subs.forEach((f) => f())
}

export function exitViewAs(): void {
  window.location.reload()
}

export const VIEW_AS_EVENT = 'sillychat:viewas'
/** From the admin console: App closes the console, then starts view-as. */
export function requestViewAs(userId: number): void {
  window.dispatchEvent(new CustomEvent<number>(VIEW_AS_EVENT, { detail: userId }))
}
