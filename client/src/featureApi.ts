import { req } from './api'
import type { Conversation, Message, PublicUser } from './types'

export interface PollInput {
  question: string
  options: string[]
  multiple: boolean
  anonymous: boolean
}

/** REST calls for the popular-features sprint (server: routes/features.js). */
export const featureApi = {
  createPoll: (conversationId: number, input: PollInput) =>
    req<{ message: Message }>('POST', `/conversations/${conversationId}/polls`, input),
  votePoll: (messageId: number, optionIds: number[]) =>
    req<{ message: Message }>('POST', `/polls/${messageId}/vote`, { optionIds }),
  closePoll: (messageId: number) => req<{ message?: Message } | undefined>('POST', `/polls/${messageId}/close`),
  setPinned: (conversationId: number, messageId: number, pinned: boolean) =>
    req<{ message: Message }>('POST', `/conversations/${conversationId}/messages/${messageId}/pin`, { pinned }),
  forwardMessage: (messageId: number, conversationIds: number[]) =>
    req<{ messages: Message[] }>('POST', `/messages/${messageId}/forward`, { conversationIds }),
  setPrefs: (conversationId: number, prefs: { pinned?: boolean; archived?: boolean; folderId?: number | null }) =>
    req<{ conversation: Conversation }>('PATCH', `/conversations/${conversationId}/prefs`, prefs),
  listBlocks: () => req<{ users: PublicUser[] }>('GET', '/blocks'),
  block: (userId: number) => req<void>('POST', `/blocks/${userId}`),
  unblock: (userId: number) => req<void>('DELETE', `/blocks/${userId}`),
}
