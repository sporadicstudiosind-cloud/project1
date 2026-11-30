import { req } from './api'
import type { Conversation, Message } from './types'

// ---- spectate ---- GET /api/admin/conversations/:id/spectate (server/src/routes/admin-conversations.js and the worker
// port). The first page (no `before`) also starts the audited session and returns the conversation.
export interface SpectatePage {
  conversation?: Conversation
  messages: Message[]
  hasMore: boolean
}

export const SPECTATE_PAGE_SIZE = 50

export function fetchSpectatePage(conversationId: number, opts: { before?: number; reason?: string } = {}): Promise<SpectatePage> {
  const sp = new URLSearchParams({ limit: String(SPECTATE_PAGE_SIZE) })
  if (opts.before) sp.set('before', String(opts.before))
  if (opts.reason) sp.set('reason', opts.reason)
  return req<SpectatePage>('GET', `/admin/conversations/${conversationId}/spectate?${sp.toString()}`)
}
