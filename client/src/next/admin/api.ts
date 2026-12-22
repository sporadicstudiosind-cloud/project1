import { ApiError, req } from '../../api'

// Admin 2.0 routes (server: /api/admin/x/...). Every call may 404 while the server side is still being built;
// pages catch that with `isMissing(err)` and show "Not available yet".

export const isMissing = (err: unknown): boolean => err instanceof ApiError && (err.status === 404 || err.status === 501)

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export type SanctionKind = 'mute' | 'ban' | 'warn' | 'limit'
export type LimitMode = 'slow' | 'readonly' | 'nomedia'

export interface Sanction {
  id: number
  kind: SanctionKind
  reason: string
  limit?: LimitMode | null
  createdAt: number
  /** Epoch ms, null = until lifted. */
  endsAt: number | null
  active: boolean
  by?: { id: number; displayName: string } | null
}
export interface SanctionsResponse { sanctions: Sanction[]; strikes?: number; strikeLimit?: number; nextStep?: string | null }
export interface SanctionInput { kind: SanctionKind; minutes?: number; reason: string; limit?: LimitMode }

export interface TimelineEvent { at: number; kind: string; text: string; ref?: { type: string; id: number } | null }
export interface AltHint { id: number; username: string; displayName: string; reasons: string[]; banned?: boolean; lastSeenAt?: number | null }

export interface SiteState {
  lockdown: 'off' | 'staff-only' | 'resting'
  restingMessage: string
  killSwitches: Record<string, boolean>
  dbBudget: { dailyRowsCap: number | null; autoDisableAt: number | null } // autoDisableAt is a percent, 1-100
}
export interface UsageInfo {
  rowsReadToday: number
  rowsWrittenToday: number
  cap: number
  resetAt: number
  topQueries: { query: string; rowsRead: number; rowsWritten?: number; count?: number }[]
}
export interface XAuditEntry {
  id: number
  at?: number
  createdAt?: number
  actor?: { id: number; displayName: string } | null
  admin?: { id: number; displayName: string } | null
  action: string
  targetLabel?: string | null
  target?: { type: string; id: number | null; label: string | null } | null
  reason?: string | null
  details?: Record<string, unknown> | null
  undoable?: boolean
  undone?: boolean
}
export interface AuditFilter { actor?: string; action?: string; from?: string; to?: string; cursor?: string | null }
export interface Announcement { id: number; text: string; kind: 'banner' | 'popup'; startsAt: number | null; endsAt: number | null }
export interface ImpersonateSnapshot {
  user: { id: number; username: string; displayName: string; role?: string }
  conversations: { id: number; name: string | null; type?: string; unreadCount?: number }[]
  recentMessages: { id: number; conversationId: number; body: string; createdAt: number; author?: { displayName: string } | null }[]
}
export interface LiveInfo { online: number; activeChats: number; msgsPerMin: number }

export const xApi = {
  setNextAccess: (id: number, enabled: boolean) => req<unknown>('POST', `/admin/x/users/${id}/next-access`, { enabled }),
  setTag: (id: number, tag: string, on: boolean) => req<{ ok: boolean }>('POST', `/admin/x/users/${id}/tag`, { tag, on }),
  grantCredits: (id: number, amount: number) => req<{ credits: number }>('POST', `/admin/x/users/${id}/credits`, { amount }),
  setPfpEffect: (id: number, effect: string | null) => req<unknown>('POST', `/admin/x/users/${id}/pfp-effect`, { effect }),
  sanction: (id: number, input: SanctionInput) => req<unknown>('POST', `/admin/x/users/${id}/sanction`, input),
  liftSanction: (id: number, sid: number) => req<unknown>('DELETE', `/admin/x/users/${id}/sanction/${sid}`),
  sanctions: (id: number) => req<SanctionsResponse>('GET', `/admin/x/users/${id}/sanctions`),
  timeline: (id: number) => req<{ events: TimelineEvent[] }>('GET', `/admin/x/users/${id}/timeline`),
  alts: (id: number) => req<{ alts: AltHint[] }>('GET', `/admin/x/users/${id}/alts`),
  bulk: (body: { action: 'purge' | 'role'; userIds: number[]; n?: number; role?: string }) => req<unknown>('POST', '/admin/x/bulk', body),
  site: () => req<SiteState>('GET', '/admin/x/site'),
  saveSite: (patch: Partial<SiteState>) => req<SiteState>('PATCH', '/admin/x/site', patch),
  usage: () => req<UsageInfo>('GET', '/admin/x/usage'),
  audit: (f: AuditFilter) =>
    req<{ entries: XAuditEntry[]; next?: string | null; cursor?: string | null }>('GET', `/admin/x/audit${qs({ actor: f.actor, action: f.action, from: f.from, to: f.to, cursor: f.cursor })}`),
  undo: (id: number) => req<unknown>('POST', `/admin/x/audit/${id}/undo`),
  announcements: () => req<{ announcements: Announcement[] }>('GET', '/admin/x/announcements'),
  addAnnouncement: (a: Omit<Announcement, 'id'>) => req<unknown>('POST', '/admin/x/announcements', a),
  deleteAnnouncement: (id: number) => req<unknown>('DELETE', `/admin/x/announcements/${id}`),
  impersonate: (id: number) => req<ImpersonateSnapshot>('GET', `/admin/x/impersonate/${id}`),
  live: () => req<LiveInfo>('GET', '/admin/x/live'),
}
