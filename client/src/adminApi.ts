import { req } from './api'
import type { CustomRoleBadge, CustomRoleStatKey } from './types'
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

export type UserFilter = 'all' | 'banned' | 'suspended' | 'flagged' | 'admins' | 'name_held' | 'name_locked'
export type ReviewAction = 'uphold' | 'dismiss'

export interface AdminUserPatch {
  role?: UserRole
  banned?: boolean
  banReason?: string
  suspendedUntil?: number | null
  resetStrikes?: boolean
  displayName?: string
  // ---- v4:CLIENT-ADMIN ----
  /** @handle change (same rules as register). */
  username?: string
  /** Required (>= 3 characters) for ban, suspend and delete when safety_require_reason is on. */
  reason?: string
  // ---- end v4:CLIENT-ADMIN ----
}

/**
 * Settings writes. The API keys are write-only: '' clears one, omitted leaves it alone.
 * The read-only `*_key_set` / `*_key_hint` fields are never sent.
 */
export type AdminSettingsPatch = Partial<
  Omit<
    AdminSettings,
    | 'openrouter_key_set' | 'openrouter_key_hint' | 'gemini_key_set' | 'gemini_key_hint'
    | 'groq_key_set' | 'groq_key_hint' | 'cerebras_key_set' | 'cerebras_key_hint' | 'mistral_key_set' | 'mistral_key_hint'
    | 'github_key_set' | 'github_key_hint' | 'custom_key_set' | 'custom_key_hint'
  >
> & {
  openrouter_api_key?: string
  gemini_api_key?: string
  groq_api_key?: string
  cerebras_api_key?: string
  mistral_api_key?: string
  github_api_key?: string
  custom_api_key?: string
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
    req<{
      announcement: string
      registrationOpen: boolean
      moderationEnabled: boolean
      /** v4: false when the owner turned @handle changes off. Absent on older servers (treated as on). */
      allowUsernameChange?: boolean
    }>('GET', '/meta'),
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
  /** v4: the reason travels in the query string (required when safety_require_reason is on). */
  deleteUser: (id: number, reason?: string) => req<void>('DELETE', `/admin/users/${id}${qs({ reason })}`),
  resetPassword: (id: number, newPassword: string) =>
    req<void>('POST', `/admin/users/${id}/reset-password`, { newPassword }),

  conversations: (q: string, page: number) =>
    req<{ conversations: AdminConversation[]; total: number }>(
      'GET',
      `/admin/conversations${qs({ q, page })}`,
    ),
  conversationMessages: (id: number, opts: { before?: number; limit?: number; reason?: string }) =>
    req<{ messages: Message[]; hasMore: boolean }>(
      'GET',
      `/admin/conversations/${id}/messages${qs({ before: opts.before, limit: opts.limit, reason: opts.reason })}`,
    ),
  deleteMessage: (id: number) => req<void>('DELETE', `/admin/messages/${id}`),
  purgeMessage: (id: number) => req<void>('DELETE', `/admin/messages/${id}/permanent`),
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
  conversationWindow: (
    id: number,
    opts: { around?: number; before?: number; after?: number; limit?: number; reason?: string },
  ) =>
    req<{ messages: Message[]; hasMore: boolean; hasNewer?: boolean }>(
      'GET',
      // v4: `reason` is sent when safety_transcript_reason is on; the server records it in the audit entry.
      `/admin/conversations/${id}/messages${qs({ around: opts.around, before: opts.before, after: opts.after, limit: opts.limit, reason: opts.reason })}`,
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

// ---- v4:CLIENT-ADMIN ----
/** Permission key lists per role, as the server reports them. */
export interface RolePermissions {
  admin: string[]
  mod: string[]
  trial?: string[]
}

export interface RoleSummary {
  role: UserRole
  rank: number
  /** Accounts holding this role. */
  count: number
}

export interface RolesResponse {
  roles: RoleSummary[]
  permissions: RolePermissions
  /** Every permission key the server knows, in server order. */
  allKeys: string[]
  /** Keys that can never be granted to admin or mod (owner-only). */
  ownerOnly: string[]
}

/** v4 settings. Older servers omit these keys; the UI then hides the controls. */
export interface V4SettingsFields {
  role_permissions: RolePermissions
  safety_require_reason: boolean
  safety_destructive_per_hour: number
  safety_owner_only_delete: boolean
  safety_transcript_reason: boolean
  safety_notify_owner: boolean
  allow_username_change: boolean
}

export type AdminSettingsV4 = Partial<V4SettingsFields> & Record<string, unknown>

export const adminV4Api = {
  /** Role counts and the permission matrix (view_users). */
  roles: () => req<RolesResponse>('GET', '/admin/roles'),
  /** Owner only. Sends the whole matrix for admin and mod; owner-only keys are ignored by the server. */
  saveRolePermissions: (role_permissions: RolePermissions) =>
    req<AdminSettingsV4>('PATCH', '/admin/settings', { role_permissions }),
  /** Owner only. Re-checks the owner's password; the target becomes owner and the caller becomes admin. */
  transferOwner: (userId: number, password: string) =>
    req<{ ok?: boolean }>('POST', '/admin/owner/transfer', { userId, password }),
  /** Settings read for the safety switches (staff may read). */
  settings: () => req<AdminSettingsV4>('GET', '/admin/settings'),
}
// ---- end v4:CLIENT-ADMIN ----

// ---- custom roles ----
export type CustomRolePerk = 'bypass_slow_mode' | 'longer_messages' | 'bigger_uploads' | 'custom_name_color'

export interface CustomRole {
  id: number
  name: string
  symbol: string
  color: string
  /** Higher = shown first and ranks higher. */
  position: number
  permissions: string[]
  perks: Record<CustomRolePerk, boolean>
  stats: CustomRoleStatKey[]
  createdAt: number
  memberCount: number
}

export interface CustomRolesResponse {
  roles: CustomRole[]
  /** Keys a role may grant (owner-only keys never). */
  grantable: string[]
  perks: CustomRolePerk[]
  stats: CustomRoleStatKey[]
  caps: { total: number; perUser: number; name: number; symbol: number }
  limits: { messageMax: number; messageMaxLong: number; uploadMax: number; uploadMaxBig: number }
  /** The caller's highest custom role position, or null when they hold none. */
  myTopPosition: number | null
}

export type CustomRoleInput = Pick<CustomRole, 'name' | 'symbol' | 'color' | 'permissions' | 'stats'> & { perks: Partial<Record<CustomRolePerk, boolean>> }

export const customRolesApi = {
  /** manage_custom_roles or assign_custom_roles. */
  list: () => req<CustomRolesResponse>('GET', '/admin/custom-roles'),
  create: (input: CustomRoleInput) => req<{ role: CustomRole }>('POST', '/admin/custom-roles', input),
  update: (id: number, patch: Partial<CustomRoleInput>) => req<{ role: CustomRole }>('PATCH', `/admin/custom-roles/${id}`, patch),
  remove: (id: number) => req<void>('DELETE', `/admin/custom-roles/${id}`),
  /** Owner/admin: every role id, top first. */
  reorder: (ids: number[]) => req<{ roles: CustomRole[] }>('PUT', '/admin/custom-roles/order', { ids }),
  assign: (userId: number, roleId: number) => req<{ customRoles: CustomRoleBadge[] }>('POST', `/admin/users/${userId}/custom-roles`, { roleId }),
  unassign: (userId: number, roleId: number) => req<{ customRoles: CustomRoleBadge[] }>('DELETE', `/admin/users/${userId}/custom-roles/${roleId}`),
}
// ---- end custom roles ----
