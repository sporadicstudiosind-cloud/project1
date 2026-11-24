import { req } from './api'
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
}
