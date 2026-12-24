import { useSyncExternalStore } from 'react'
import { req } from '../../api'
import { onViewAsStart } from '../../viewAs'
import type { PublicUser } from '../../types'

/* Sidebar categories: my own headers that chats are sorted into. Synced to the account (server), cached here. */
export interface ChatFolder { id: number; name: string; position: number; collapsed: boolean }

let folders: ChatFolder[] = []
let loaded = false
const subs = new Set<() => void>()
const set = (next: ChatFolder[]) => { folders = [...next].sort((a, b) => a.position - b.position || a.id - b.id); subs.forEach((f) => f()) }

export async function loadFolders(): Promise<void> {
  try { set((await req<{ folders: ChatFolder[] }>('GET', '/folders')).folders); loaded = true } catch { /* keep what we have */ }
}
onViewAsStart(() => { set([]); loaded = false })
export function useFolders(): ChatFolder[] {
  if (!loaded) { loaded = true; void loadFolders() }
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => folders)
}
if (typeof window !== 'undefined') window.addEventListener('focus', () => { if (loaded) void loadFolders() })

const apply = async (p: Promise<{ folders: ChatFolder[] }>): Promise<ChatFolder[]> => { set((await p).folders); return folders }
export const createFolder = (name: string) => apply(req('POST', '/folders', { name }))
export const renameFolder = (id: number, name: string) => apply(req('PATCH', `/folders/${id}`, { name }))
export function toggleFolder(id: number) {
  const f = folders.find((x) => x.id === id); if (!f) return
  set(folders.map((x) => (x.id === id ? { ...x, collapsed: !x.collapsed } : x))) // instant; the server catches up
  void apply(req('PATCH', `/folders/${id}`, { collapsed: !f.collapsed })).catch(() => {})
}
export function moveFolder(id: number, dir: -1 | 1) {
  const ids = folders.map((f) => f.id); const i = ids.indexOf(id); const j = i + dir
  if (i < 0 || j < 0 || j >= ids.length) return
  ;[ids[i], ids[j]] = [ids[j], ids[i]]
  set(ids.map((fid, k) => ({ ...folders.find((f) => f.id === fid)!, position: k })))
  void apply(req('PUT', '/folders/order', { ids })).catch(() => {})
}
export const deleteFolder = (id: number) => apply(req('DELETE', `/folders/${id}`))

/** Who has read up to a message, for big channels (#general) whose payload carries no member list. */
export const fetchSeen = (conversationId: number, messageId: number) =>
  req<{ count: number; users: PublicUser[]; hidden?: boolean }>('GET', `/conversations/${conversationId}/seen?messageId=${messageId}`)
