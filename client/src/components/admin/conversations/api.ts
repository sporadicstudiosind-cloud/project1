import { req } from '../../../api'
import type { Message, Severity } from '../../../types'

// Admin → Conversations: the list filters and the per-conversation detail endpoints
// (server/src/routes/admin-conversations.js, worker/src/routes/admin-conversations.ts).

export type ConvKind = 'dm' | 'group' | 'general' | 'suggestions' | 'court' | 'mods'
export type ConvTypeFilter = 'all' | 'dm' | 'group' | 'global'
export type ConvActiveFilter = 'any' | '24h' | '7d' | '30d' | 'inactive'
export type ConvModeratedFilter = 'any' | 'hidden' | 'deleted' | 'either'
export type ConvSort = 'activity' | 'messages' | 'members' | 'flags' | 'created'
export type TranscriptFilter = 'all' | 'flagged' | 'hidden' | 'deleted' | 'attachments' | 'system'

export interface UserRef { id: number; username: string | null; displayName: string | null }
export interface MiniUser { id: number; username: string; displayName: string }

export interface ConvFilters {
  q: string
  type: ConvTypeFilter
  flags: 'any' | 'open'
  moderated: ConvModeratedFilter
  active: ConvActiveFilter
  createdBy: string
  member: string
  sort: ConvSort
  dir: 'desc' | 'asc'
  page: number
}
export const DEFAULT_FILTERS: ConvFilters = {
  q: '', type: 'all', flags: 'any', moderated: 'any', active: 'any', createdBy: '', member: '', sort: 'activity', dir: 'desc', page: 1,
}

export interface ConvRow {
  id: number
  type: 'dm' | 'group'
  kind: ConvKind
  name: string | null
  isGlobal: boolean
  createdAt: number
  createdBy: UserRef | null
  memberCount: number
  messageCount: number
  lastMessageAt: number | null
  openFlags: number
  flags: number
  members: MiniUser[]
}
export interface ConvListResult {
  conversations: ConvRow[]
  total: number
  page: number
  pageSize: number
  filters: { createdBy: MiniUser | null; member: MiniUser | null }
  unresolved: ('createdBy' | 'member')[]
  /** ---- spectate ---- the viewer may watch conversations live (permission + the owner's switch) */
  canSpectate?: boolean
}

/**
 * Server action reasons that mean the viewer lacks a permission all start with "Needs the" (actionsFor in
 * server/worker admin-conversations). Controls with such a reason are not rendered at all (staff only see what they
 * may use); other reasons (a DM has no name, a global channel, hierarchy) still explain a disabled control.
 */
export const lacksPermission = (reason: string | null | undefined): boolean => !!reason && reason.startsWith('Needs the')

/** null = allowed; otherwise why the control is disabled. */
export interface ConvActions {
  rename: string | null
  slowMode: string | null
  clearPhoto: string | null
  delete: string | null
  removeMembers: string | null
  hideMessages: string | null
  deleteMessages: string | null
  deleteFiles: string | null
  viewAudit: string | null
}
export interface ConvOverview {
  conversation: {
    id: number
    type: 'dm' | 'group'
    kind: ConvKind
    name: string | null
    topic: string
    isGlobal: boolean
    avatarUrl: string | null
    theme: string | null
    themeByStaff: boolean
    slowModeSeconds: number
    createdAt: number
    createdBy: UserRef | null
    memberCount: number
    members: MiniUser[]
  }
  stats: {
    messages: number; last7: number; last30: number; system: number; members: number; files: number
    flagsOpen: number; flagsTotal: number; hidden: number; deleted: number; firstAt: number | null; lastAt: number | null
  }
  daily30: { date: string; count: number }[]
  topPosters: (MiniUser & { count: number })[]
  actions: ConvActions
  deletePhrase: string | null
  /** ---- spectate ---- "Spectate live" is allowed here (never for global channels) */
  canSpectate?: boolean
  /** The viewer is a member (they open the chat normally instead of spectating). */
  isMember?: boolean
}
export interface ConvMember {
  id: number
  username: string
  displayName: string
  siteRole: 'owner' | 'admin' | 'mod' | 'trial' | 'user'
  banned: boolean
  suspended: boolean
  groupRole: 'owner' | 'admin' | 'member'
  nickname: string | null
  joinedAt: number
  lastReadMessageId: number | null
  lastReadAt: number | null
  notify: 'all' | 'mentions' | 'none'
  muted: boolean
  archived: boolean
  pinned: boolean
  messageCount: number
  lastMessageAt: number | null
  removable: string | null
}
export interface ConvMedia {
  messageId: number
  url: string
  name: string
  type: string | null
  kind: 'image' | 'gif' | 'video' | 'audio' | 'file'
  key: string | null
  hidden: boolean
  createdAt: number
  author: UserRef | null
}
export interface ConvFlag {
  id: number
  messageId: number | null
  author: UserRef | null
  reporter: { username: string; displayName: string } | null
  body: string
  categories: string[]
  severity: Severity
  reason: string
  source: 'ai' | 'report' | 'admin'
  status: 'open' | 'upheld' | 'dismissed'
  createdAt: number
  reviewedAt: number | null
  reviewer: string | null
  messageHidden: boolean
  messageDeleted: boolean
}
export interface ConvAuditEntry {
  id: number
  action: string
  targetType: string | null
  targetId: number | null
  admin: { id: number; displayName: string } | null
  details: Record<string, unknown>
  createdAt: number
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  const s = sp.toString()
  return s ? `?${s}` : ''
}
const base = (id: number) => `/admin/conversations/${id}`
/** Drops filter values equal to the default so the request (and the audit trail) stays short. */
function filterParams(f: ConvFilters) {
  const out: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(f) as [keyof ConvFilters, string | number][]) {
    if (v !== DEFAULT_FILTERS[k] && v !== '') out[k] = v
  }
  return out
}

export const convApi = {
  list: (f: ConvFilters) => req<ConvListResult>('GET', `/admin/conversations/browse${qs(filterParams(f))}`),
  overview: (id: number, reason?: string) => req<ConvOverview>('GET', `${base(id)}/overview${qs({ reason })}`),
  find: (id: number, o: { q?: string; filter?: TranscriptFilter; before?: number; limit?: number; reason?: string }) =>
    req<{ messages: Message[]; hasMore: boolean; total: number | null }>(
      'GET',
      `${base(id)}/find${qs({ q: o.q, filter: o.filter && o.filter !== 'all' ? o.filter : undefined, before: o.before, limit: o.limit, reason: o.reason })}`,
    ),
  at: (id: number, t: number, reason?: string) => req<{ messageId: number | null; exact: boolean }>('GET', `${base(id)}/at${qs({ t, reason })}`),
  members: (id: number, q: string, page: number, reason?: string) =>
    req<{ members: ConvMember[]; total: number; page: number; pageSize: number }>('GET', `${base(id)}/members${qs({ q, page, reason })}`),
  addMember: (id: number, username: string) => req<{ displayName: string }>('POST', `${base(id)}/members`, { username }),
  removeMember: (id: number, userId: number, reason?: string) =>
    req<{ ok: boolean; conversationDeleted: boolean }>('DELETE', `${base(id)}/members/${userId}`, reason ? { reason } : {}),
  media: (id: number, before?: number, reason?: string) =>
    req<{ items: ConvMedia[]; hasMore: boolean; total: number | null; canDelete: string | null }>('GET', `${base(id)}/media${qs({ before, reason })}`),
  moderation: (id: number, reason?: string) =>
    req<{ counts: { open: number; upheld: number; dismissed: number; total: number }; flags: ConvFlag[]; audit: ConvAuditEntry[] | null }>(
      'GET',
      `${base(id)}/moderation${qs({ reason })}`,
    ),
  update: (id: number, patch: { name?: string; slowModeSeconds?: number; clearPhoto?: true; reason?: string }) =>
    req<{ changes: string[]; conversation: { id: number; name: string | null; slowModeSeconds: number; avatarUrl: string | null }; actions: ConvActions }>(
      'PATCH',
      base(id),
      patch,
    ),
  remove: (id: number, confirm: string, reason?: string) => req<{ ok: boolean }>('DELETE', base(id), { confirm, reason }),
}

/** Display name for a list row or the detail header: the group name, or the participants. */
export function convTitle(c: { kind: ConvKind; name: string | null; members: MiniUser[]; memberCount: number }): string {
  if (c.kind === 'general' || c.kind === 'court' || c.kind === 'mods') return `#${c.kind}`
  if (c.kind === 'suggestions') return c.name ?? 'Suggestion box'
  if (c.name) return c.name
  const names = c.members.map((m) => m.displayName)
  if (!names.length) return c.kind === 'dm' ? 'Direct message' : 'Group'
  const extra = c.memberCount - names.length
  return extra > 0 ? `${names.join(', ')} +${extra}` : names.join(c.kind === 'dm' ? ' & ' : ', ')
}
export const KIND_LABEL: Record<ConvKind, string> = { dm: 'DM', group: 'Group', general: '#general', suggestions: 'Suggestions', court: '#court', mods: '#mods' }
