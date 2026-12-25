import { ApiError, req } from '../../api'
import { actionLine } from '../../components/admin/ux2/auditFormat'
import type { UserRole } from '../../types'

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
  /** null: the server has no key to read Cloudflare's numbers. */
  rowsReadToday: number | null
  rowsWrittenToday: number | null
  cap: number
  resetAt: number
  topQueries: { query: string; rowsRead: number; rowsWritten?: number; count?: number }[] | null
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
  /** The server can reverse this kind of action. */
  reversible?: boolean
  undone?: boolean
}
export interface AuditFilter { actor?: string; action?: string; from?: string; to?: string; cursor?: string | null }
export interface ImpersonateSnapshot {
  user: { id: number; username: string; displayName: string; role?: string }
  conversations: { id: number; name: string | null; type?: string; unreadCount?: number }[]
  recentMessages: { id: number; conversationId: number; body: string; createdAt: number; author?: { displayName: string } | null }[]
}
export interface LiveInfo { online: number; activeChats: number; msgsPerMin: number }

// ---- the owner's own powers (server: routes/owner-powers.ts) ----
export type ApprovalKind = 'ban' | 'role' | 'delete' | 'purge' | 'site'
export interface Loan { perm: string; until: number }
export interface PowerPerson { id: number; username: string; displayName: string; avatarUrl?: string | null; avatarColor: string; role?: UserRole; frozenAt: number | null; loans: Loan[] }
export interface StaffRequest { id: number; kind: ApprovalKind; label: string; reason: string; status: 'waiting' | 'approved' | 'refused' | 'failed'; result: string | null; createdAt: number; by: { id: number; displayName: string; username: string; avatarUrl: string | null; avatarColor: string } }
export interface DayEntry { id: number; action: string; details: Record<string, unknown>; target: string | null; createdAt: number; undoable: boolean; undone: boolean }
export interface OwnerState { approval: ApprovalKind[]; staff: PowerPerson[]; waiting: StaffRequest[]; decided: StaffRequest[]; readOnly: { id: number; name: string }[]; onlineCount: number; aiExempt?: PowerPerson[] }
const O = '/admin/x/owner'
export const ownerApi = {
  get: () => req<OwnerState>('GET', O),
  freeze: (id: number, on: boolean) => req<unknown>('POST', `${O}/users/${id}/freeze`, { on }),
  aiExempt: (id: number, on: boolean) => req<unknown>('POST', `${O}/users/${id}/ai-exempt`, { on }),
  freezeAll: (on: boolean) => req<{ changed: number }>('POST', `${O}/freeze-all`, { on }),
  lend: (id: number, perm: string, minutes: number) => req<{ loans: Loan[] }>('POST', `${O}/users/${id}/lend`, { perm, minutes }),
  day: (id: number) => req<{ entries: DayEntry[] }>('GET', `${O}/users/${id}/day`),
  undoDay: (id: number, ids: number[]) => req<{ done: number[]; skipped: { id: number; why: string }[]; more: boolean }>('POST', `${O}/users/${id}/undo-day`, { ids }),
  hideDay: (id: number) => req<{ hidden: number }>('POST', `${O}/users/${id}/hide-day`),
  setApproval: (kinds: ApprovalKind[]) => req<{ approval: ApprovalKind[] }>('PUT', `${O}/approval`, { kinds }),
  answer: (id: number, ok: boolean) => req<{ ok: boolean; error: string | null }>('POST', `${O}/requests/${id}`, { ok }),
  readOnly: (id: number, on: boolean) => req<{ readOnly: boolean }>('POST', `${O}/chats/${id}/read-only`, { on }),
  rain: (amount: number) => req<{ people: number }>('POST', `${O}/rain`, { amount }),
  party: (kind: string) => req<unknown>('POST', `${O}/party`, { kind }),
}

export interface DeletedAccount {
  user: { id: number; username: string; displayName: string; avatarUrl: string | null; avatarColor: string }
  self: boolean; by: string | null; reason: string; deletedAt: number; purgeAt: number; banned: boolean; canAct: boolean; canErase: boolean
}
export const deletedApi = {
  list: () => req<{ accounts: DeletedAccount[] }>('GET', '/admin/x/deleted'),
  restore: (id: number) => req<{ ok: boolean }>('POST', `/admin/x/deleted/${id}/restore`),
  erase: (id: number, username: string) => req<{ ok: boolean }>('POST', `/admin/x/deleted/${id}/erase`, { username }),
}

interface RawEvent { type: string; at: number; body?: string | null; hidden?: boolean; private?: boolean; previousBody?: string | null; action?: string; details?: Record<string, unknown>; admin?: { name: string } | null }
/** One plain sentence per event. The text of private messages is never sent here, so those say only that one was sent. */
function eventLine(e: RawEvent): TimelineEvent {
  const by = e.admin?.name ? `, by ${e.admin.name}` : ''
  const why = typeof e.details?.reason === 'string' && e.details.reason ? `: ${e.details.reason}` : ''
  const text = e.type === 'message' ? (e.private ? 'Sent a private message' : `Said "${e.body || '(attachment)'}"${e.hidden ? ' (now hidden)' : ''}`)
    : e.type === 'delete' ? 'Deleted a message'
    : e.type === 'edit' ? (e.previousBody ? `Edited a message that said "${e.previousBody}"` : 'Edited a private message')
    : e.type === 'rename' ? `Name changed${by}`
    : `${actionLine(e.action ?? '', 'them', e.details)}${by}${why}`
  return { at: e.at, kind: e.type, text }
}

export const xApi = {
  setNextAccess: (id: number, enabled: boolean) => req<unknown>('POST', `/admin/x/users/${id}/next-access`, { enabled }),
  setTag: (id: number, tag: string, on: boolean) => req<{ ok: boolean }>('POST', `/admin/x/users/${id}/tag`, { tag, on }),
  grantCredits: (id: number, amount: number) => req<{ credits: number }>('POST', `/admin/x/users/${id}/credits`, { amount }),
  setPfpEffect: (id: number, effect: string | null) => req<unknown>('POST', `/admin/x/users/${id}/pfp-effect`, { effect }),
  sanction: (id: number, input: SanctionInput) => req<unknown>('POST', `/admin/x/users/${id}/sanction`, input),
  liftSanction: (id: number, sid: number) => req<unknown>('DELETE', `/admin/x/users/${id}/sanction/${sid}`),
  sanctions: async (id: number): Promise<SanctionsResponse> => {
    const r = await req<{ sanctions: (Omit<Sanction, 'endsAt' | 'by'> & { expiresAt: number | null; createdBy: { id: number; name: string } | null })[]; strikes?: number }>('GET', `/admin/x/users/${id}/sanctions`)
    return { ...r, sanctions: r.sanctions.map((s) => ({ ...s, endsAt: s.expiresAt, by: s.createdBy ? { id: s.createdBy.id, displayName: s.createdBy.name } : null })) }
  },
  timeline: async (id: number): Promise<{ events: TimelineEvent[] }> => {
    const r = await req<{ events: RawEvent[] }>('GET', `/admin/x/users/${id}/timeline`)
    return { events: r.events.map(eventLine) }
  },
  alts: async (id: number): Promise<{ alts: AltHint[] }> => {
    const r = await req<{ alts: { user: { id: number; username: string; displayName: string }; sharedDevices: number; lastSeen: number | null; banned: boolean }[] }>('GET', `/admin/x/users/${id}/alts`)
    return { alts: r.alts.map((x) => ({ id: x.user.id, username: x.user.username, displayName: x.user.displayName, reasons: [x.sharedDevices === 1 ? 'Same device' : `${x.sharedDevices} shared devices`], banned: x.banned, lastSeenAt: x.lastSeen })) }
  },
  bulk: (body: { action: 'purge' | 'role'; userIds: number[]; n?: number; role?: string }) => req<unknown>('POST', '/admin/x/bulk', body),
  site: () => req<SiteState>('GET', '/admin/x/site'),
  saveSite: (patch: Partial<SiteState>) => req<SiteState>('PATCH', '/admin/x/site', patch),
  usage: () => req<UsageInfo>('GET', '/admin/x/usage'),
  audit: (f: AuditFilter) =>
    req<{ entries: XAuditEntry[]; next?: string | null; cursor?: string | null }>('GET', `/admin/x/audit${qs({ actor: f.actor, action: f.action, from: f.from, to: f.to, cursor: f.cursor })}`),
  undo: (id: number) => req<unknown>('POST', `/admin/x/audit/${id}/undo`),
  impersonate: (id: number) => req<ImpersonateSnapshot>('GET', `/admin/x/impersonate/${id}`),
  live: () => req<LiveInfo>('GET', '/admin/x/live'),
}
