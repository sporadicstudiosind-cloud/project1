import type {
  Attachment,
  Conversation,
  Me,
  Message,
  PublicUser,
  UserStatus,
} from './types'
import { handleBanned } from './modstate'

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong'
}

/** Shared fetch wrapper (also used by adminApi.ts). Throws ApiError with the server's `error` text. */
export async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  let payload: BodyInit | undefined
  if (body instanceof FormData) {
    payload = body
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(`/api${path}`, { method, credentials: 'include', headers, body: payload })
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
    throw new ApiError(message, res.status)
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
}

export const api = {
  register: (body: { username: string; password: string; displayName?: string }) =>
    req<{ user: Me }>('POST', '/auth/register', body),
  login: (body: { username: string; password: string }) =>
    req<{ user: Me }>('POST', '/auth/login', body),
  logout: () => req<void>('POST', '/auth/logout'),
  me: () => req<{ user: Me }>('GET', '/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    req<void>('POST', '/auth/change-password', { currentPassword, newPassword }),
  deleteAccount: (password: string) => req<void>('DELETE', '/auth/account', { password }),

  searchUsers: (q: string) =>
    req<{ users: PublicUser[] }>('GET', `/users/search?q=${encodeURIComponent(q)}`),
  getUser: (id: number) => req<{ user: PublicUser }>('GET', `/users/${id}`),
  updateMe: (patch: ProfilePatch) => req<{ user: Me }>('PATCH', '/users/me', patch),

  listConversations: () => req<{ conversations: Conversation[] }>('GET', '/conversations'),
  getConversation: (id: number) =>
    req<{ conversation: Conversation }>('GET', `/conversations/${id}`),
  createDm: (userId: number) =>
    req<{ conversation: Conversation }>('POST', '/conversations', { type: 'dm', userId }),
  createGroup: (name: string, memberIds: number[]) =>
    req<{ conversation: Conversation }>('POST', '/conversations', {
      type: 'group',
      name,
      memberIds,
    }),
  updateConversation: (id: number, patch: { name?: string; topic?: string }) =>
    req<{ conversation: Conversation }>('PATCH', `/conversations/${id}`, patch),
  addMembers: (id: number, userIds: number[]) =>
    req<{ conversation: Conversation }>('POST', `/conversations/${id}/members`, { userIds }),
  removeMember: (id: number, userId: number) =>
    req<void>('DELETE', `/conversations/${id}/members/${userId}`),
  markRead: (id: number, messageId: number) =>
    req<void>('POST', `/conversations/${id}/read`, { messageId }),
  setMuted: (id: number, muted: boolean) => req<void>('PATCH', `/conversations/${id}/mute`, { muted }),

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
    body: { body: string; replyToId?: number; attachment?: Attachment },
  ) => req<{ message: Message }>('POST', `/conversations/${id}/messages`, body),
  editMessage: (id: number, messageId: number, body: string) =>
    req<{ message: Message }>('PATCH', `/conversations/${id}/messages/${messageId}`, { body }),
  deleteMessage: (id: number, messageId: number) =>
    req<void>('DELETE', `/conversations/${id}/messages/${messageId}`),
  toggleReaction: (id: number, messageId: number, emoji: string) =>
    req<{ message: Message }>('POST', `/conversations/${id}/messages/${messageId}/reactions`, {
      emoji,
    }),
  searchMessages: (q: string) =>
    req<{ results: Message[] }>('GET', `/conversations/search/messages?q=${encodeURIComponent(q)}`),

  upload: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return req<Attachment>('POST', '/uploads', form)
  },
}
