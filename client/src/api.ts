import type {
  AccountPrefs,
  Attachment,
  Conversation,
  CustomStatus,
  Me,
  MediaItem, // ---- v3:PANELS ----
  MediaKind,
  Message,
  Bookmark,
  UserProfileResponse,
  StaffActionsResponse,
  NotifyLevel, // ---- v3:SIDEBAR ----
  PublicUser,
  UserStatus,
} from './types'
import { handleBanned } from './modstate'
import { viewAsRule } from './viewAsState'
// ---- v3:SHELL ----
import { reportMaintenance } from './components/shell/maintenance'
import { reportDeviceBlocked } from './components/shell/deviceBlock' // ---- device ban ----
// ---- end v3:SHELL ----

export class ApiError extends Error {
  readonly status: number
  // ---- v3:COMPOSER ----
  /** The parsed error body (e.g. `retryAfter` on a 429 slow-mode response). */
  readonly data: unknown

  constructor(message: string, status: number, data?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
    // ---- end v3:COMPOSER ----
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong'
}

// Device id (device bans): the server keeps it in the HttpOnly `sc_dev` cookie and echoes it in the `x-sc-dev` response
// header; we mirror it here and send it back as a fallback in case the cookie was cleared. A random id, nothing more.
const DEVICE_KEY = 'sillychat-dev'
const DEVICE_RE = /^[0-9a-f]{32}$/
function storedDevice(): string | null {
  try {
    const v = localStorage.getItem(DEVICE_KEY)
    return v && DEVICE_RE.test(v) ? v : null
  } catch {
    return null
  }
}
function rememberDevice(res: Response) {
  const v = res.headers.get('x-sc-dev')
  if (!v || !DEVICE_RE.test(v)) return
  try {
    if (localStorage.getItem(DEVICE_KEY) !== v) localStorage.setItem(DEVICE_KEY, v)
  } catch {
    // storage unavailable: the cookie alone still works
  }
}

/** Shared fetch wrapper (also used by adminApi.ts). Throws ApiError with the server's `error` text. */
export async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const rule = viewAsRule(method, path)
  if (rule.no) throw new ApiError(rule.no, 403)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (rule.as) headers['x-view-as'] = rule.as
  const dev = path.startsWith('/auth/') ? storedDevice() : null
  if (dev) headers['x-sc-dev'] = dev
  let payload: BodyInit | undefined
  if (body instanceof FormData) {
    payload = body
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(`/api${path}`, { method, credentials: 'include', headers, body: payload })
  rememberDevice(res)
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = undefined
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = undefined
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed (${res.status})`
    if (res.status === 403 && message === 'This account has been banned') handleBanned(message)
    // ---- device ban ----
    if (res.status === 403 && data && typeof data === 'object' && (data as { deviceBlocked?: unknown }).deviceBlocked === true) {
      reportDeviceBlocked(message)
    }
    // ---- v3:SHELL ----
    if (res.status === 503 && data && typeof data === 'object' && (data as { maintenance?: unknown }).maintenance === true) {
      reportMaintenance(message)
    }
    // 1.5: the site went to "resting" while this tab was open. Reload (at most once a minute) so the server serves the resting page.
    if (res.status === 503 && data && typeof data === 'object' && (data as { resting?: unknown }).resting === true) {
      try {
        const last = Number(sessionStorage.getItem('sc-resting-reload') || 0)
        if (Date.now() - last > 60_000) { sessionStorage.setItem('sc-resting-reload', String(Date.now())); window.location.reload() }
      } catch { /* storage blocked: stay put */ }
    }
    // ---- end v3:SHELL ----
    // ---- v3:COMPOSER ----
    throw new ApiError(message, res.status, data)
    // ---- end v3:COMPOSER ----
  }
  return data as T
}

export interface ProfilePatch {
  displayName?: string
  bio?: string
  avatarColor?: string
  avatarUrl?: string | null
  status?: UserStatus
  readReceipts?: boolean
  discoverable?: boolean
  theme?: string | null
  // ---- prefs ----
  prefs?: AccountPrefs
  bannerColor?: string | null
  // ---- end prefs ----
}

export const api = {
  // ---- v3:SHELL ---- inviteCode is required by the server when registration is invite-only.
  register: (body: { username: string; password: string; displayName?: string; inviteCode?: string; ref?: string; avatarColor?: string }) =>
    req<{ user: Me; latestAnnouncementId?: number }>('POST', '/auth/register', body),
  handleFree: (name: string) => req<{ free: boolean | null; suggestion: string | null }>('GET', `/auth/handle/${encodeURIComponent(name)}`),
  login: (body: { username: string; password: string }) =>
    req<{ user: Me; latestAnnouncementId?: number }>('POST', '/auth/login', body),
  logout: async () => {
    // Stop this browser receiving the account's pushes (needs the session, so it runs before sign-out).
    await import('./push').then((m) => m.disablePush()).catch(() => {})
    return req<void>('POST', '/auth/logout')
  },
  // latestAnnouncementId: the newest announcement id, for the unread dot (announce.ts).
  me: () => req<{ user: Me; latestAnnouncementId?: number; staffWaiting?: number }>('GET', '/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    req<void>('POST', '/auth/change-password', { currentPassword, newPassword }),
  deleteAccount: (password: string) => req<void>('DELETE', '/auth/account', { password }),

  searchUsers: (q: string) =>
    req<{ users: PublicUser[] }>('GET', `/users/search?q=${encodeURIComponent(q)}`),
  getUser: (id: number) => req<{ user: PublicUser }>('GET', `/users/${id}`),
  updateMe: (patch: ProfilePatch) => req<{ user: Me }>('PATCH', '/users/me', patch),
  // ---- prefs ----
  // ---- end prefs ----
  // ---- v3:PROFILE ----
  /** Sets (or with null, clears) the viewer's custom status. */
  setCustomStatus: (customStatus: CustomStatus | null) =>
    req<{ user: Me }>('PATCH', '/users/me', { customStatus }),
  // ---- end v3:PROFILE ----

  /** `since` (the `at` of an earlier answer): only the chats that changed after it. A server that ignores it sends all. */
  listConversations: (since?: number) => req<{ conversations: Conversation[]; at?: number }>('GET', `/conversations${since ? `?since=${since}` : ''}`),
  getConversation: (id: number) =>
    req<{ conversation: Conversation }>('GET', `/conversations/${id}`),
  suggestedUsers: () => req<{ users: PublicUser[] }>('GET', '/users/suggested'),
  discoverUsers: (q: string, offset = 0) =>
    req<{ users: (PublicUser & { createdAt?: number })[]; hasMore: boolean }>(
      'GET', `/users/discover?q=${encodeURIComponent(q)}&offset=${offset}`),
  createDm: (userId: number) =>
    req<{ conversation: Conversation }>('POST', '/conversations', { type: 'dm', userId }),
  createGroup: (name: string, memberIds: number[]) =>
    req<{ conversation: Conversation }>('POST', '/conversations', {
      type: 'group',
      name,
      memberIds,
    }),
  updateConversation: (id: number, patch: { name?: string; topic?: string; avatarUrl?: string | null; theme?: string | null }) =>
    req<{ conversation: Conversation }>('PATCH', `/conversations/${id}`, patch),
  addMembers: (id: number, userIds: number[]) =>
    req<{ conversation: Conversation }>('POST', `/conversations/${id}/members`, { userIds }),
  setNickname: (id: number, userId: number, nickname: string | null) =>
    req<{ conversation: Conversation }>('PATCH', `/conversations/${id}/members/${userId}`, { nickname }),
  removeMember: (id: number, userId: number) =>
    req<void>('DELETE', `/conversations/${id}/members/${userId}`),
  markRead: (id: number, messageId: number) =>
    req<void>('POST', `/conversations/${id}/read`, { messageId }),
  setMuted: (id: number, muted: boolean) => req<void>('PATCH', `/conversations/${id}/mute`, { muted }),
  // ---- v3:MSG ----
  star: (messageId: number, starred: boolean) => req<void>('POST', `/messages/${messageId}/star`, { starred }),
  // ---- end v3:MSG ----
  /** Saves (bookmarks) or unsaves a message. Private to the caller; returns the message as they see it. */
  bookmark: (messageId: number, on: boolean) =>
    req<{ message: Message }>(on ? 'PUT' : 'DELETE', `/messages/${messageId}/bookmark`),
  /** Saved messages, newest-saved first. Pass the last row's savedAt and message id to read the next page. */
  bookmarks: (cursor?: { before: number; beforeId: number }) => {
    const qs = cursor ? `?before=${cursor.before}&beforeId=${cursor.beforeId}` : ''
    return req<{ bookmarks: Bookmark[]; hasMore: boolean }>('GET', `/bookmarks${qs}`)
  },

  listMessages: (id: number, opts: { before?: number; limit?: number }) => {
    const params = new URLSearchParams()
    if (opts.before !== undefined) params.set('before', String(opts.before))
    if (opts.limit !== undefined) params.set('limit', String(opts.limit))
    const qs = params.toString()
    return req<{ messages: Message[]; hasMore: boolean }>(
      'GET',
      `/conversations/${id}/messages${qs ? `?${qs}` : ''}`,
    )
  },
  sendMessage: (
    id: number,
    // ---- v3:COMPOSER ----
    body: { body: string; replyToId?: number; attachment?: Attachment; clientId?: string; fx?: string },
    // ---- end v3:COMPOSER ----
  ) => req<{ message: Message }>('POST', `/conversations/${id}/messages`, body),
  editMessage: (id: number, messageId: number, body: string) =>
    req<{ message: Message }>('PATCH', `/conversations/${id}/messages/${messageId}`, { body }),
  deleteMessage: (id: number, messageId: number) =>
    req<void>('DELETE', `/conversations/${id}/messages/${messageId}`),
  toggleReaction: (id: number, messageId: number, emoji: string) =>
    req<{ message: Message }>('POST', `/conversations/${id}/messages/${messageId}/reactions`, {
      emoji,
    }),
  /** Jump to date: the first message on or after `date` (ms) in a conversation, else its newest. */
  messageAt: (conversationId: number, date: number) =>
    req<{ id: number | null }>('GET', `/conversations/${conversationId}/messages/at?date=${Math.max(0, Math.floor(date))}`),
  searchMessages: (q: string) =>
    req<{ results: Message[] }>('GET', `/conversations/search/messages?q=${encodeURIComponent(q)}`),

  // ---- v3:SIDEBAR ----
  setNotify: (id: number, notify: NotifyLevel) =>
    req<void>('PATCH', `/conversations/${id}/prefs`, { notify }),
  // ---- end v3:SIDEBAR ----

  // ---- v3:PANELS ----
  /** Public profile plus bio, join date and conversations the viewer shares with the user. */
  userProfile: (id: number) => req<UserProfileResponse>('GET', `/users/${id}`),
  /** Staff actions the viewer may take on this person from a profile card ([] for non-staff and without the permission). */
  staffActions: (id: number) => req<StaffActionsResponse>('GET', `/users/${id}/staff-actions`),
  /** One page of a conversation's media. Pass the smallest messageId seen so far as `before`. */
  media: (conversationId: number, kind: MediaKind, before?: number) => {
    const params = new URLSearchParams({ kind, limit: '30' })
    if (before !== undefined) params.set('before', String(before))
    return req<{ items: MediaItem[]; hasMore: boolean }>('GET', `/conversations/${conversationId}/media?${params}`)
  },
  /** Starred messages across all conversations, newest first. */
  stars: (before?: number) => {
    const qs = before !== undefined ? `?before=${before}` : ''
    return req<{ messages: Message[]; hasMore: boolean }>('GET', `/stars${qs}`)
  },
  replies: (conversationId: number, messageId: number) =>
    req<{ messages: Message[] }>('GET', `/conversations/${conversationId}/messages/${messageId}/replies`),
  /** A window of messages centred on messageId (used to find a thread parent that is not loaded). */
  aroundMessage: (conversationId: number, messageId: number, limit = 20) =>
    req<{ messages: Message[]; hasMore: boolean; hasNewer: boolean }>(
      'GET',
      `/conversations/${conversationId}/messages?around=${messageId}&limit=${limit}`,
    ),
  /** Group owner/admin only. 0 turns slow mode off. */
  setSlowMode: (conversationId: number, slowModeSeconds: number) =>
    req<{ conversation: Conversation }>('PATCH', `/conversations/${conversationId}`, { slowModeSeconds }),
  // ---- end v3:PANELS ----

  // ---- v3:SCROLL ----
  /** Messages centred on messageId: `{messages, hasMore, hasNewer}`. Used to open a conversation at a message. */
  messagesAround: (id: number, messageId: number, limit = 50) =>
    req<{ messages: Message[]; hasMore: boolean; hasNewer: boolean }>(
      'GET',
      `/conversations/${id}/messages?around=${messageId}&limit=${limit}`,
    ),
  /** The page of messages newer than messageId (ascending): `{messages, hasNewer}`. */
  messagesAfter: (id: number, messageId: number, limit = 50) =>
    req<{ messages: Message[]; hasNewer: boolean }>(
      'GET',
      `/conversations/${id}/messages?after=${messageId}&limit=${limit}`,
    ),
  // ---- end v3:SCROLL ----

  upload: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return req<Attachment>('POST', '/uploads', form)
  },
}

// ---- v4:CLIENT-ADMIN ----
export interface ProfilePatch {
  /** Own @handle (3–24 letters, digits or underscores). Refused when the owner turned handle changes off. */
  username?: string
}
// ---- end v4:CLIENT-ADMIN ----
