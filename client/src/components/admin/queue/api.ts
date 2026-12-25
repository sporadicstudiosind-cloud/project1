import { req } from '../../../api'
import type { Flag, FlagStatus, PublicUser, Severity } from '../../../types'

// ---- mod queue ---- GET /api/admin/queue and /api/admin/queue/count (server/src/routes/admin-queue.js, worker
// src/routes/admin-queue.ts). Actions reuse the existing admin endpoints (adminApi / adminUx2Api).

export type QueueType = 'report' | 'ai' | 'filter' | 'image' | 'name'
export type QueueSort = 'newest' | 'severity'

export interface QueueFlag extends Flag {
  type: QueueType
  messageDeleted: boolean
  attachment: { url: string; type: string; name: string } | null
  conversation: { id: number; type: string; name: string | null } | null
}

/** May this viewer dismiss this flag? A report someone made about you needs another admin or the owner. */
export const canDismiss = (g: QueueGroup, f: Pick<QueueFlag, 'type'>, meId: number) => g.can.review || (!!g.can.dismiss && !(f.type === 'report' && g.user?.id === meId))
export const anyDismiss = (g: QueueGroup, meId: number) => g.can.review || g.flags.some((f) => canDismiss(g, f, meId))

/** Which one-click actions the viewer may use on this author (the server applies the permission and rank rules). */
export interface QueueCan {
  review: boolean
  /** Admins may dismiss (not uphold) flags about themselves and other admins. Absent on the older server: same as review. */
  dismiss?: boolean
  hide: boolean
  delete: boolean
  warn: boolean
  suspend: boolean
  ban: boolean
  resetName: boolean
}

export interface QueueGroup {
  key: string
  user: (PublicUser & { bannedAt: number | null; suspendedUntil: number | null; strikes: number }) | null
  count: number
  maxSeverity: Severity
  latestAt: number
  /** Ids of the group's flags in the current view (up to 200), for "act on all". */
  flagIds: number[]
  /** The first few flags in full. */
  flags: QueueFlag[]
  can: QueueCan
}

export interface QueuePage {
  groups: QueueGroup[]
  total: number
  counts: Record<QueueType | 'all', number>
  pageSize: number
  canSpectate: boolean
}

export interface QueueQuery {
  status: FlagStatus | 'all'
  type: QueueType | 'all'
  severity: Severity | 'all'
  category: string
  sort: QueueSort
  group: 'author' | 'none'
  page: number
}

export const queueApi = {
  list: (q: QueueQuery) => {
    const sp = new URLSearchParams({ status: q.status, type: q.type, severity: q.severity, sort: q.sort, group: q.group, page: String(q.page) })
    if (q.category && q.category !== 'all') sp.set('category', q.category)
    return req<QueuePage>('GET', `/admin/queue?${sp.toString()}`)
  },
  count: () => req<{ open: number }>('GET', '/admin/queue/count'),
}

export const TYPE_LABEL: Record<QueueType, string> = {
  report: 'User report',
  ai: 'AI flag',
  filter: 'Word filter',
  image: 'Image',
  name: 'Name',
}
