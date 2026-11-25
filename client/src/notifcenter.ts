import { useSyncExternalStore } from 'react'

/**
 * Notification Center: a history of the notifications that mattered (messages, mentions, announcements, updates,
 * staff alerts, theme unlocks). Kept per device in localStorage, newest first, capped at 60.
 */
export type NotifKind = 'message' | 'mention' | 'announcement' | 'update' | 'staff' | 'theme' | 'connection' | 'info'
export interface Notif {
  id: string
  kind: NotifKind
  title: string
  body: string
  at: number
  read: boolean
  conversationId?: number
  messageId?: number
  /** Merge key: a newer notification with the same group replaces the older one (e.g. one per chat). */
  group?: string
  count?: number
}

const KEY = 'sillychat-notifs'
const MAX = 60
const listeners = new Set<() => void>()
let items: Notif[] = load()

function load(): Notif[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((n) => n && typeof n.id === 'string').slice(0, MAX) : []
  } catch {
    return []
  }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(items)) } catch { /* storage blocked: history lasts this session */ }
  listeners.forEach((l) => l())
}

export function recordNotif(n: Omit<Notif, 'id' | 'at' | 'read'> & { at?: number }): void {
  const at = n.at ?? Date.now()
  if (n.group) {
    const old = items.find((x) => x.group === n.group && !x.read)
    if (old) {
      items = [{ ...old, ...n, at, read: false, count: (old.count ?? 1) + 1 }, ...items.filter((x) => x !== old)]
      save()
      return
    }
  }
  items = [{ ...n, id: `${at}-${Math.random().toString(36).slice(2, 7)}`, at, read: false, count: 1 }, ...items].slice(0, MAX)
  save()
}
export function markAllRead() { if (items.some((n) => !n.read)) { items = items.map((n) => ({ ...n, read: true })); save() } }
export function markRead(id: string) { items = items.map((n) => (n.id === id ? { ...n, read: true } : n)); save() }
/** Opening a chat marks its notifications read. */
export function markConversationRead(conversationId: number) {
  if (items.some((n) => n.conversationId === conversationId && !n.read)) {
    items = items.map((n) => (n.conversationId === conversationId ? { ...n, read: true } : n))
    save()
  }
}
export function clearNotifs() { items = []; save() }
/** Remove every notification of one kind (e.g. 'update' once the new version is running). */
export function removeNotifs(kind: NotifKind) {
  if (items.some((n) => n.kind === kind)) { items = items.filter((n) => n.kind !== kind); save() }
}

const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l) }
export const useNotifs = () => useSyncExternalStore(subscribe, () => items)
export const useUnreadNotifs = () => useSyncExternalStore(subscribe, () => items.filter((n) => !n.read).length)
