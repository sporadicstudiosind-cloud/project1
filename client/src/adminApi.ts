import { req } from './api'
// ---- v3:ADMIN-UX2 imports ----
import type { AdminNote, BulkUserAction, FlagSource, Severity } from './types'
// ---- end v3:ADMIN-UX2 imports ----
// ---- v3:ADMIN-FEAT imports ----
import type { Severity as V3Severity } from './types'
// ---- end v3:ADMIN-FEAT imports ----
import type {
  AdminConversation,
  AdminSettings,
  AdminStats,
  AdminUser,
  AdminUserConversation,
  AuditEntry,
  Flag,
  FlagStatus,
  Message,
  ModerationProvider,
  AiModerationStatus,
  TestResult,
  UserRole,
} from './types'

export type UserFilter = 'all' | 'banned' | 'suspended' | 'flagged' | 'admins'
export type ReviewAction = 'uphold' | 'dismiss'

export interface AdminUserPatch {
  role?: UserRole
  banned?: boolean
  banReason?: string
  suspendedUntil?: number | null
  resetStrikes?: boolean
  displayName?: string
}

/**
 * Settings writes. The API keys are write-only: '' clears one, omitted leaves it alone.
 * The read-only `*_key_set` / `*_key_hint` fields are never sent.
 */
export type AdminSettingsPatch = Partial<
  Omit<AdminSettings, 'openrouter_key_set' | 'openrouter_key_hint' | 'gemini_key_set' | 'gemini_key_hint'>
> & {
  openrouter_api_key?: string
  gemini_api_key?: string
}

// ---- v3:ADMIN-FEAT types ----
export interface ActivityDay {
  /** UTC day, 'YYYY-MM-DD'. */
  date: string
  messages: number
  signups: number
  flags: number
  activeUsers: number
}

export interface ModerationStats {
  byCategory: Record<string, number>
  bySource: { ai: number; report: number; admin: number }
  bySeverity: { low: number; medium: number; high: number }
  upheld: number
  dismissed: number
  open: number
  /** Fraction 0..1: dismissed / (upheld + dismissed). A proxy for AI false positives. */
  dismissRate: number
}

export type RegistrationMode = 'open' | 'invite' | 'closed'
export type BlocklistAction = 'flag' | 'block'
export type BlocklistSeverity = Exclude<V3Severity, 'none'>

export interface BlocklistEntry {
  /** Client-generated stable id (string). */
  id: string
  pattern: string
  isRegex: boolean
  action: BlocklistAction
  severity: BlocklistSeverity
}

export interface BlocklistMatch {
  id: string
  pattern: string
  action: BlocklistAction
}

/** Settings keys added in v3 (branding, maintenance, blocklist, invites, announcement scheduling). */
export interface V3SettingsFields {
  blocklist: BlocklistEntry[]
  registration_mode: RegistrationMode
  app_name: string
  accent_color: string
  welcome_message: string
  maintenance_mode: boolean
  maintenance_message: string
  announcement_starts_at: number | null
  announcement_ends_at: number | null
}

export type AdminSettingsV3 = AdminSettings & V3SettingsFields
export type AdminSettingsV3Patch = AdminSettingsPatch & Partial<V3SettingsFields>

export interface Invite {
  code: string
  createdBy: { id: number; displayName: string } | null
  note: string
  /** null (or 0) = unlimited uses. */
  maxUses: number | null
  uses: number
  /** Epoch ms, or null = never expires. */
  expiresAt: number | null
  createdAt: number
}

export interface CreateInviteInput {
  maxUses?: number
  expiresInHours?: number
  note?: string
}

// ---- end v3:ADMIN-FEAT types ----

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

/** Admin API under /api/admin, plus the few public moderation endpoints the admin UI and the message views use. */
export const adminApi = {
  meta: () =>
    req<{ announcement: string; registrationOpen: boolean; moderationEnabled: boolean }>('GET', '/meta'),
  reportMessage: (conversationId: number, messageId: number, reason: string) =>
    req<{ ok: boolean }>(
      'POST',
      `/conversations/${conversationId}/messages/${messageId}/report`,
      reason ? { reason } : {},
    ),

  stats: () => req<AdminStats>('GET', '/admin/stats'),

  users: (q: string, filter: UserFilter, page: number) =>
    req<{ users: AdminUser[]; total: number }>('GET', `/admin/users${qs({ q, filter, page })}`),
  user: (id: number) =>
    req<{ user: AdminUser; flags: Flag[]; conversations: AdminUserConversation[] }>('GET', `/admin/users/${id}`),
  updateUser: (id: number, patch: AdminUserPatch) => req<AdminUser>('PATCH', `/admin/users/${id}`, patch),
  deleteUser: (id: number) => req<void>('DELETE', `/admin/users/${id}`),
  resetPassword: (id: number, newPassword: string) =>
    req<void>('POST', `/admin/users/${id}/reset-password`, { newPassword }),

  conversations: (q: string, page: number) =>
    req<{ conversations: AdminConversation[]; total: number }>(
      'GET',
      `/admin/conversations${qs({ q, page })}`,
    ),
  conversationMessages: (id: number, opts: { before?: number; limit?: number }) =>
    req<{ messages: Message[]; hasMore: boolean }>(
      'GET',
      `/admin/conversations/${id}/messages${qs({ before: opts.before, limit: opts.limit })}`,
    ),
  deleteMessage: (id: number) => req<void>('DELETE', `/admin/messages/${id}`),
  setMessageHidden: (id: number, hidden: boolean) =>
    req<unknown>('POST', `/admin/messages/${id}/hide`, { hidden }),

  flags: (status: FlagStatus | 'all', page: number) =>
    req<{ flags: Flag[]; total: number }>('GET', `/admin/flags${qs({ status, page })}`),
  reviewFlag: (id: number, action: ReviewAction) => req<Flag>('POST', `/admin/flags/${id}/review`, { action }),

  settings: () => req<AdminSettings>('GET', '/admin/settings'),
  saveSettings: (patch: AdminSettingsPatch) => req<AdminSettings>('PATCH', '/admin/settings', patch),
  /** Sends one sample classification with the saved key/model of `provider` (default: the primary). */
  testConnection: (provider?: ModerationProvider) =>
    req<TestResult>('POST', '/admin/settings/test', provider ? { provider } : {}),
  moderationStatus: () => req<AiModerationStatus>('GET', '/admin/moderation/status'),

  audit: (page: number) => req<{ entries: AuditEntry[]; total: number }>('GET', `/admin/audit${qs({ page })}`),
  broadcast: (text: string) => req<unknown>('POST', '/admin/broadcast', { text }),

  // ---- v3:ADMIN-FEAT ----
  /** Per-day counts for the last `days` UTC days (oldest first). */
  activity: (days = 14) => req<{ days: ActivityDay[] }>('GET', `/admin/stats/activity${qs({ days })}`),
  moderationStats: (days = 30) => req<ModerationStats>('GET', `/admin/moderation/stats${qs({ days })}`),
  /** Full settings including the v3 keys (blocklist, registration_mode, branding, maintenance, announcement window). */
  settingsV3: () => req<AdminSettingsV3>('GET', '/admin/settings'),
  saveSettingsV3: (patch: AdminSettingsV3Patch) => req<AdminSettingsV3>('PATCH', '/admin/settings', patch),
  /** Replaces the whole blocklist (max 200 entries). */
  saveBlocklist: (blocklist: BlocklistEntry[]) => req<AdminSettingsV3>('PATCH', '/admin/settings', { blocklist }),
  /** Tests text against the SAVED blocklist (not an unsaved draft). */
  blocklistTest: (text: string) => req<{ matches: BlocklistMatch[] }>('POST', '/admin/blocklist/test', { text }),

  invites: () => req<{ invites: Invite[] }>('GET', '/admin/invites'),
  createInvite: (input: CreateInviteInput) => req<{ invite: Invite }>('POST', '/admin/invites', input),
  deleteInvite: (code: string) => req<void>('DELETE', `/admin/invites/${encodeURIComponent(code)}`),
  // Bulk flag review, reopen, bulk users, notes/warnings, logout-all, audit and users CSV
  // live in adminUx2Api (ADMIN-UX2 block below), so they are not repeated here.
  // ---- end v3:ADMIN-FEAT ----
}

// ---- v3:ADMIN-UX2 ----
export interface FlagQuery {
  status: FlagStatus | 'all'
  source?: FlagSource | 'all'
  severity?: Severity | 'all'
  category?: string
  page: number
}

export interface AuditQuery {
  action?: string
  adminId?: number
  from?: string
  to?: string
  page?: number
}

/** Downloads a CSV from /api/... with the session cookie (fetch, then a blob link). */
async function downloadCsv(path: string, filename: string): Promise<void> {
  const res = await fetch(`/api${path}`, { credentials: 'include' })
  if (!res.ok) throw new Error(`Export failed (${res.status})`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const adminUx2Api = {
  /** Bulk user action (never includes the acting admin; the caller filters). Returns the updated users. */
  bulkUsers: (ids: number[], action: BulkUserAction, extra: { reason?: string; hours?: number } = {}) =>
    req<{ users: AdminUser[] }>('POST', '/admin/users/bulk', { ids, action, ...extra }),
  logoutAll: (id: number) => req<void>('POST', `/admin/users/${id}/logout-all`),
  userNotes: (id: number) => req<{ notes: AdminNote[] }>('GET', `/admin/users/${id}/notes`),
  addUserNote: (id: number, kind: 'note' | 'warning', body: string) =>
    req<{ note?: AdminNote } | AdminNote>('POST', `/admin/users/${id}/notes`, { kind, body }),
  deleteNote: (noteId: number) => req<void>('DELETE', `/admin/notes/${noteId}`),

  flagsQuery: (f: FlagQuery) =>
    req<{ flags: Flag[]; total: number }>(
      'GET',
      `/admin/flags${qs({ status: f.status, source: f.source && f.source !== 'all' ? f.source : undefined, severity: f.severity && f.severity !== 'all' ? f.severity : undefined, category: f.category, page: f.page })}`,
    ),
  reopenFlag: (id: number) => req<Flag>('POST', `/admin/flags/${id}/review`, { action: 'reopen' }),
  bulkReviewFlags: (ids: number[], action: ReviewAction) =>
    req<{ flags: Flag[] }>('POST', '/admin/flags/bulk-review', { ids, action }),

  /**
   * Transcript window. `around` centres on a message (returns older and newer context);
   * `before` / `after` page from an existing message id.
   */
  conversationWindow: (id: number, opts: { around?: number; before?: number; after?: number; limit?: number }) =>
    req<{ messages: Message[]; hasMore: boolean; hasNewer?: boolean }>(
      'GET',
      `/admin/conversations/${id}/messages${qs({ around: opts.around, before: opts.before, after: opts.after, limit: opts.limit })}`,
    ),

  auditQuery: (f: AuditQuery) =>
    req<{ entries: AuditEntry[]; total: number }>(
      'GET',
      `/admin/audit${qs({ action: f.action, adminId: f.adminId, from: f.from, to: f.to, page: f.page })}`,
    ),
  auditCsvPath: (f: AuditQuery) =>
    `/admin/audit${qs({ action: f.action, adminId: f.adminId, from: f.from, to: f.to, format: 'csv' })}`,
  usersCsvPath: (q: string, filter: UserFilter) => `/admin/users${qs({ q, filter, format: 'csv' })}`,
  downloadCsv,
}
// ---- end v3:ADMIN-UX2 ----
