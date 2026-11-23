import { api } from './api'
import { featureApi, type PollInput } from './featureApi'
import { convTitle } from './conv'
import { notifyText } from './notify'
import { store } from './store'
import type { Conversation, Message } from './types'

/** Feature state changes. Components call these; the store is the only source of UI truth. */

function myId(): number {
  const me = store.getState().me
  if (!me) throw new Error('Not signed in')
  return me.id
}

function arrive(message: Message): void {
  store.dispatch({ type: 'messageArrived', message, myId: myId(), countUnread: false })
}

function setBlocked(ids: number[]): void {
  store.dispatch({ type: 'blockedIds', ids })
}

export async function loadBlocks(): Promise<void> {
  const { users } = await featureApi.listBlocks()
  setBlocked(users.map((u) => u.id))
}

export async function blockUser(userId: number): Promise<void> {
  await featureApi.block(userId)
  setBlocked([...new Set([...store.getState().blockedIds, userId])])
}

export async function unblockUser(userId: number): Promise<void> {
  await featureApi.unblock(userId)
  setBlocked(store.getState().blockedIds.filter((id) => id !== userId))
}

export async function createPoll(conversationId: number, input: PollInput): Promise<void> {
  const { message } = await featureApi.createPoll(conversationId, input)
  arrive(message)
}

export async function votePoll(messageId: number, optionIds: number[]): Promise<void> {
  const { message } = await featureApi.votePoll(messageId, optionIds)
  store.dispatch({ type: 'messageUpdated', message })
}

export async function closePoll(messageId: number): Promise<void> {
  const res = await featureApi.closePoll(messageId)
  if (res?.message) store.dispatch({ type: 'messageUpdated', message: res.message })
}

/** Pin or unpin; the pinned list lives on the conversation, so refetch it. */
export async function setPinned(conversationId: number, messageId: number, pinned: boolean): Promise<void> {
  const { message } = await featureApi.setPinned(conversationId, messageId, pinned)
  store.dispatch({ type: 'messageUpdated', message })
  const { conversation } = await api.getConversation(conversationId)
  store.dispatch({ type: 'upsertConversation', conversation })
}

export async function forwardMessage(messageId: number, conversationIds: number[]): Promise<void> {
  const { messages } = await featureApi.forwardMessage(messageId, conversationIds)
  for (const m of messages ?? []) arrive(m)
}

/** Pin or archive a conversation for me. Optimistic, reverted if the server refuses. */
export async function setConversationPrefs(
  conversationId: number,
  prefs: { pinned?: boolean; archived?: boolean },
): Promise<void> {
  const prev: Conversation | undefined = store.getState().conversations[conversationId]
  if (!prev) return
  store.dispatch({ type: 'upsertConversation', conversation: { ...prev, ...prefs } })
  try {
    const { conversation } = await featureApi.setPrefs(conversationId, prefs)
    store.dispatch({ type: 'upsertConversation', conversation })
  } catch (err) {
    store.dispatch({ type: 'upsertConversation', conversation: prev })
    throw err
  }
}

export interface MentionPayload {
  conversationId: number
  messageId: number
  from: { id: number; displayName: string }
}

/**
 * Socket 'mention'. Marks the conversation row with an "@" badge until opened. Notifies
 * only when the conversation is muted (message:new already notifies for unmuted ones).
 */
export function handleMention(p: MentionPayload, onOpen: () => void): void {
  const s = store.getState()
  const me = s.me
  if (!me || p.from.id === me.id) return
  const conv = s.conversations[p.conversationId]
  const viewing = s.activeId === p.conversationId && s.focused
  if (!viewing) store.dispatch({ type: 'mention', conversationId: p.conversationId })
  if (!conv || !conv.muted || !document.hidden) return
  const loaded = s.messages[p.conversationId]?.items.find((m) => m.id === p.messageId)
  const where = conv.type === 'group' ? ` in ${convTitle(conv, me.id)}` : ''
  const body = loaded?.body || 'Open the conversation to read it.'
  notifyText(`${p.from.displayName} mentioned you${where}`, body, `sillychat-mention-${p.conversationId}`, onOpen)
}
