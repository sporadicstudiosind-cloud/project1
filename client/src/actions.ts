import { api, ApiError } from './api'
import { requestNotificationPermission } from './notify'
import { loadBlocks } from './featureActions'
import { reportDeliveredFor } from './receipts'
import { socket } from './socket'
import { store } from './store'
import type { Attachment, Conversation, Me, Message, PublicUser } from './types'

const PAGE_SIZE = 50

async function refreshConversations(): Promise<void> {
  const { conversations } = await api.listConversations()
  store.dispatch({ type: 'conversations', list: conversations })
  // Initial load, resync and reconnect all pass through here: mark what we just received as delivered.
  const myId = store.getState().me?.id
  if (myId !== undefined) reportDeliveredFor(conversations, myId)
}

async function fetchConversation(id: number): Promise<void> {
  try {
    const { conversation } = await api.getConversation(id)
    store.dispatch({ type: 'upsertConversation', conversation })
  } catch (err) {
    // Forbidden or missing means we are no longer a member.
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      store.dispatch({ type: 'removeConversation', id })
    }
  }
}

async function loadLatest(conversationId: number): Promise<Message[]> {
  const res = await api.listMessages(conversationId, { limit: PAGE_SIZE })
  store.dispatch({
    type: 'messagesLoaded',
    conversationId,
    messages: res.messages,
    hasMore: res.hasMore,
    prepend: false,
  })
  return res.messages
}

/** Marks a conversation read up to messageId (defaults to the newest loaded message). */
function markRead(conversationId: number, messageId?: number): void {
  const s = store.getState()
  const me = s.me
  const conv = s.conversations[conversationId]
  if (!me || !conv) return
  const target = messageId ?? s.messages[conversationId]?.items.at(-1)?.id
  if (target === undefined) return
  const mine = conv.members.find((m) => m.id === me.id)
  if (mine && mine.lastReadMessageId >= target && conv.unreadCount === 0) return
  store.dispatch({ type: 'memberRead', conversationId, userId: me.id, messageId: target })
  api.markRead(conversationId, target).catch(() => {
    // Next read attempt will retry; nothing else depends on this.
  })
}

async function afterAuth(): Promise<void> {
  void loadBlocks().catch(() => {})
  try {
    await refreshConversations()
  } catch {
    // Sidebar stays empty; the user can reload.
  }
}

function currentMe(): Me {
  const me = store.getState().me
  if (!me) throw new Error('Not signed in')
  return me
}

/** Every user-facing state change goes through here. Components call these and read the store. */
export const actions = {
  async bootstrap(): Promise<void> {
    let user: Me | null = null
    try {
      user = (await api.me()).user
    } catch {
      user = null
    }
    store.dispatch({ type: 'me', me: user })
    if (user) await afterAuth()
  },

  async login(username: string, password: string): Promise<void> {
    void requestNotificationPermission()
    const { user } = await api.login({ username, password })
    store.dispatch({ type: 'me', me: user })
    await afterAuth()
  },

  async register(username: string, password: string, displayName?: string): Promise<void> {
    void requestNotificationPermission()
    const { user } = await api.register({
      username,
      password,
      ...(displayName ? { displayName } : {}),
    })
    store.dispatch({ type: 'me', me: user })
    await afterAuth()
  },

  async logout(): Promise<void> {
    try {
      await api.logout()
    } catch {
      // Clear local state regardless.
    }
    store.dispatch({ type: 'me', me: null })
  },

  /** Drops the session locally (used after deleting the account). */
  clearSession(): void {
    store.dispatch({ type: 'me', me: null })
  },

  upsertConversation(conversation: Conversation): void {
    store.dispatch({ type: 'upsertConversation', conversation })
  },

  removeConversation(id: number): void {
    store.dispatch({ type: 'removeConversation', id })
  },

  refreshConversations,
  fetchConversation,

  /** After a socket reconnect: catch up on the list and the open conversation. */
  async resync(): Promise<void> {
    await refreshConversations().catch(() => {})
    const id = store.getState().activeId
    if (id === null) return
    const msgs = await loadLatest(id).catch(() => [] as Message[])
    const last = msgs.at(-1)
    if (last && store.getState().focused) markRead(id, last.id)
  },

  async openConversation(id: number | null): Promise<void> {
    store.dispatch({ type: 'setActive', id })
    if (id === null) return
    if (store.getState().messages[id]) {
      markRead(id)
      return
    }
    try {
      const msgs = await loadLatest(id)
      markRead(id, msgs.at(-1)?.id)
    } catch {
      // Leaves the loading placeholder; reselecting the conversation retries.
    }
  },

  /** Loads the page of messages older than the oldest loaded one. */
  async loadOlder(conversationId: number): Promise<void> {
    const bucket = store.getState().messages[conversationId]
    if (!bucket || !bucket.hasMore || bucket.items.length === 0) return
    const res = await api.listMessages(conversationId, {
      before: bucket.items[0].id,
      limit: PAGE_SIZE,
    })
    store.dispatch({
      type: 'messagesLoaded',
      conversationId,
      messages: res.messages,
      hasMore: res.hasMore,
      prepend: true,
    })
  },

  markRead,

  async sendMessage(
    conversationId: number,
    input: { body: string; replyToId?: number; attachment?: Attachment },
  ): Promise<void> {
    const me = currentMe()
    const { message } = await api.sendMessage(conversationId, input)
    store.dispatch({ type: 'messageArrived', message, myId: me.id, countUnread: false })
    markRead(conversationId, message.id)
  },

  async editMessage(conversationId: number, messageId: number, body: string): Promise<void> {
    const { message } = await api.editMessage(conversationId, messageId, body)
    store.dispatch({ type: 'messageUpdated', message })
  },

  async deleteMessage(conversationId: number, messageId: number): Promise<void> {
    const existing = store.getState().messages[conversationId]?.items.find((m) => m.id === messageId)
    await api.deleteMessage(conversationId, messageId)
    if (existing) {
      store.dispatch({
        type: 'messageUpdated',
        message: { ...existing, body: '', attachment: null, deleted: true, reactions: [] },
      })
    }
  },

  async toggleReaction(conversationId: number, messageId: number, emoji: string): Promise<void> {
    const { message } = await api.toggleReaction(conversationId, messageId, emoji)
    store.dispatch({ type: 'messageUpdated', message })
  },

  setTyping(conversationId: number, isTyping: boolean): void {
    if (socket.connected) socket.emit('typing', { conversationId, isTyping })
  },

  async setMuted(conversationId: number, muted: boolean): Promise<void> {
    const conv = store.getState().conversations[conversationId]
    if (!conv) return
    store.dispatch({ type: 'upsertConversation', conversation: { ...conv, muted } })
    try {
      await api.setMuted(conversationId, muted)
    } catch (err) {
      store.dispatch({ type: 'upsertConversation', conversation: conv })
      throw err
    }
  },

  applyUser(user: PublicUser): void {
    store.dispatch({ type: 'userUpdated', user })
  },
}
