import { useSyncExternalStore } from 'react'
import { req } from './api'
import { socket } from './socket'

// Announcements feed: API types and calls, and the unread dot. The dot compares the newest announcement id the server
// reported (/auth/me, login, register, and the announcement:new socket event) with the last id this browser saw, kept in
// localStorage per user. Nothing is written to the database for it.

export interface AnnouncementAuthor { id: number; name: string; username: string }
export interface AnnouncementItem {
  id: number
  title: string
  body: string
  askReply: boolean
  replyPrompt: string | null
  createdAt: number
  author: AnnouncementAuthor | null
  myReply: { body: string; createdAt: number } | null
  /** Staff (broadcast) only. */
  replyCount?: number
}
export interface AnnouncementPage { items: AnnouncementItem[]; nextCursor: number | null; canBroadcast: boolean }
export interface AnnouncementReply { user: AnnouncementAuthor; body: string; createdAt: number }
export interface PublicNotice { text: string; on: boolean }

export const announceApi = {
  list: (before?: number) => req<AnnouncementPage>('GET', `/announcements${before ? `?before=${before}` : ''}`),
  reply: (id: number, body: string) => req<{ reply: { body: string; createdAt: number } }>('POST', `/announcements/${id}/reply`, { body }),
  editReply: (id: number, body: string) => req<{ reply: { body: string } }>('PATCH', `/announcements/${id}/reply`, { body }),
  post: (input: { title: string; body: string; askReply: boolean; replyPrompt?: string }) =>
    req<{ announcement: AnnouncementItem }>('POST', '/admin/announcements', input),
  remove: (id: number) => req<{ ok: boolean }>('DELETE', `/admin/announcements/${id}`),
  replies: (id: number) => req<{ replies: AnnouncementReply[] }>('GET', `/admin/announcements/${id}/replies`),
  publicNotice: () => req<PublicNotice>('GET', '/admin/announcements/public-notice'),
  setPublicNotice: (notice: PublicNotice) => req<PublicNotice>('PUT', '/admin/announcements/public-notice', notice),
}

// ---- unread dot ----
let latest = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const seenKey = (userId: number) => `sillychat-announce-seen:${userId}`
const seenCache = new Map<number, number>()

function seenFor(userId: number): number {
  const hit = seenCache.get(userId)
  if (hit !== undefined) return hit
  let v = 0
  try {
    v = Number(window.localStorage.getItem(seenKey(userId))) || 0
  } catch {
    v = 0 // storage blocked: the dot shows until the feed is opened
  }
  seenCache.set(userId, v)
  return v
}

/** The server's newest announcement id, from /auth/me, login or register. Authoritative: a deletion can lower it. */
export function setLatestAnnouncementId(id: number | undefined | null): void {
  const next = typeof id === 'number' && id >= 0 ? id : 0
  if (next === latest) return
  latest = next
  emit()
}

/** Marks the feed as read up to `id` for this user (the newest id on the page the viewer opened). */
export function markAnnouncementsSeen(userId: number, id: number): void {
  if (!id || id <= seenFor(userId)) return
  seenCache.set(userId, id)
  try {
    window.localStorage.setItem(seenKey(userId), String(id))
  } catch {
    // storage blocked: the dot returns on reload
  }
  emit()
}

function unreadFor(userId: number | null | undefined): boolean {
  return userId != null && latest > seenFor(userId)
}

/** True while there is an announcement this user has not opened the feed for. */
export function useAnnounceUnread(userId: number | null | undefined): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => unreadFor(userId),
  )
}

/** Socket wiring: a new post raises the latest id live (the top banner is handled by modstate). */
export function bindAnnouncementRealtime(): () => void {
  const onNew = (payload: { id?: number } | null) => {
    if (payload && typeof payload.id === 'number') setLatestAnnouncementId(Math.max(latest, payload.id))
  }
  socket.on('announcement:new', onNew)
  return () => {
    socket.off('announcement:new', onNew)
  }
}
