import { joinFromLink } from './groupInvite'
import { clearRef, savedRef } from './invite'
import { api, ApiError } from './api'
import { requestNotificationPermission } from './notify'
import { loadBlocks } from './featureActions'
import { reportDeliveredFor } from './receipts'
import { socket } from './socket'
import { setStaffWaiting } from './staffWaiting'
import { store } from './store'
import { errorMessage } from './api'
import { toast } from './ui'
import { applyAccountPrefs, stopPrefsSync } from './prefsSync' // ---- prefs ----
import { flushPrefsSync } from './prefsQueue'
import type { Attachment, Conversation, Me, Message, PublicUser } from './types'
import { clearLastConversation } from './lastConversation'
import { clearDraftsFor } from './drafts'
import { fetchSpectatePage } from './spectateApi' // ---- spectate ----
import { viewAsActive, viewAsUser } from './viewAs'
import { spectateForced } from './spectate'
// ---- v3:COMPOSER ----
import { describeSendError, isPolicyRejection } from './composerErrors'
import { setLatestAnnouncementId } from './announce' // ---- announcements ----
// ---- end v3:COMPOSER ----

const PAGE_SIZE = 50
/** ---- spectate ---- the conversation is the one being watched read-only (not a member; see spectate.ts). */
const isSpectating = (id: number) => store.getState().spectate?.conversation.id === id && (!store.getState().conversations[id] || viewAsActive())

/** When the server built the list we hold (its clock), for the cheap "anything since?" check on first connect. */
let listAt = 0
/** Signed in here before: the chat list is asked for together with the account, not after it. */
const HERE = 'sc-in'
const early = () => { try { return localStorage.getItem(HERE) === '1' ? api.listConversations().catch(() => null) : null } catch { return null } }
const setHere = (on: boolean) => { try { if (on) localStorage.setItem(HERE, '1'); else localStorage.removeItem(HERE) } catch { /* storage blocked */ } }

async function refreshConversations(ready?: Awaited<ReturnType<typeof api.listConversations>> | null): Promise<void> {
  if (viewAsActive()) return // view-as shows the target's list; a resync must not swap the admin's own list back in
  const { conversations, at } = ready ?? await api.listConversations()
  listAt = at ?? 0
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
  // ---- v3:SCROLL ----
  // A jumped window does not reach the newest message: never mark the newest loaded one as read.
  if (messageId === undefined && s.messages[conversationId]?.hasNewer) return
  // ---- end v3:SCROLL ----
  // ---- v3:COMPOSER ----
  // Optimistic (pending) messages have negative ids and are not on the server: never mark those read.
  const target = messageId ?? s.messages[conversationId]?.items.findLast((m) => m.id > 0)?.id
  // ---- end v3:COMPOSER ----
  if (target === undefined) return
  const mine = conv.members.find((m) => m.id === me.id)
  if (mine && mine.lastReadMessageId >= target && conv.unreadCount === 0) return
  store.dispatch({ type: 'memberRead', conversationId, userId: me.id, messageId: target })
  api.markRead(conversationId, target).catch(() => {
    // Next read attempt will retry; nothing else depends on this.
  })
}

/** Someone arrived with a group link: join it now that they are signed in. */
const joinGroupLink = (justSignedUp: boolean) => joinFromLink(justSignedUp, (id) => !!store.getState().conversations[id], async (conv) => {
  actions.upsertConversation(conv)
  await actions.openConversation(conv.id)
}).catch((e) => { toast.error(errorMessage(e)) })

async function afterAuth(ready?: Awaited<ReturnType<typeof early>>): Promise<void> {
  setHere(true)
  applyAccountPrefs(store.getState().me?.prefs) // ---- prefs ----
  void loadBlocks().catch(() => {})
  try {
    await refreshConversations(ready)
  } catch {
    // Sidebar stays empty; the user can reload.
  }
}

// ---- v3:SCROLL ----
const NEWER_PAGE_SIZE = 100
const catchingUp = new Set<number>()
let jumpSeq = 0

/** Records the viewer's read position before the conversation is marked read (drives the unread divider). */
function captureUnreadAnchor(conversationId: number): void {
  const s = store.getState()
  const conv = s.conversations[conversationId]
  const mine = conv && s.me ? conv.members.find((m) => m.id === s.me?.id) : undefined
  store.dispatch({
    type: 'unreadAnchor',
    conversationId,
    messageId: mine?.lastReadMessageId ?? 0,
    count: conv?.unreadCount ?? 0,
  })
}

/** Loads newer pages (?after=) until a non-contiguous window reaches the newest message. */
async function catchUpNewer(conversationId: number): Promise<void> {
  if (catchingUp.has(conversationId)) return
  catchingUp.add(conversationId)
  try {
    for (;;) {
      const bucket = store.getState().messages[conversationId]
      // Optimistic (pending) messages have negative ids and are not on the server: the cursor is the last confirmed one.
      const last = bucket?.items.filter((m) => m.id > 0).at(-1)
      if (!bucket?.hasNewer || !last) break
      const res = await api.messagesAfter(conversationId, last.id, NEWER_PAGE_SIZE)
      store.dispatch({ type: 'messagesNewer', conversationId, messages: res.messages, hasNewer: res.hasNewer })
      if (res.messages.length === 0) break
    }
  } catch {
    // The window stays as it is; opening the conversation again retries.
  } finally {
    catchingUp.delete(conversationId)
  }
  const s = store.getState()
  if (s.activeId === conversationId && s.messages[conversationId] && !s.messages[conversationId].hasNewer) {
    markRead(conversationId)
  }
}

/** Opens a conversation with messageId in view; the chat scrolls to it and highlights it. Throws on failure. */
async function jumpTo(conversationId: number, messageId: number): Promise<void> {
  // ---- spectate ---- read-only view: only messages already loaded can be scrolled to
  if (isSpectating(conversationId)) {
    if (!store.getState().messages[conversationId]?.items.some((m) => m.id === messageId)) throw new Error('That message is not loaded')
    store.dispatch({ type: 'jumpRequest', conversationId, messageId, seq: ++jumpSeq })
    return
  }
  if (!store.getState().conversations[conversationId]) {
    await fetchConversation(conversationId)
    if (!store.getState().conversations[conversationId]) throw new Error('You are no longer in that conversation')
  }
  // Before anything marks the conversation read. An open conversation keeps its divider.
  if (store.getState().activeId !== conversationId) captureUnreadAnchor(conversationId)
  const loaded = store.getState().messages[conversationId]?.items.some((m) => m.id === messageId)
  if (!loaded) {
    const res = await api.messagesAround(conversationId, messageId)
    store.dispatch({
      type: 'messagesWindow',
      conversationId,
      messages: res.messages,
      hasMore: res.hasMore,
      hasNewer: res.hasNewer,
    })
  }
  store.dispatch({ type: 'setActive', id: conversationId })
  store.dispatch({ type: 'jumpRequest', conversationId, messageId, seq: ++jumpSeq })
  if (store.getState().messages[conversationId]?.hasNewer) void catchUpNewer(conversationId)
  else markRead(conversationId)
}

/** Replaces a non-contiguous window with the newest page (the "jump to latest" action). */
async function jumpToLatest(conversationId: number): Promise<void> {
  if (isSpectating(conversationId)) { // ---- spectate ----
    const page = await fetchSpectatePage(conversationId, { before: Number.MAX_SAFE_INTEGER, reason: store.getState().spectate?.reason })
    store.dispatch({ type: 'messagesWindow', conversationId, messages: page.messages, hasMore: page.hasMore, hasNewer: false })
    return
  }
  const res = await api.listMessages(conversationId, { limit: PAGE_SIZE })
  store.dispatch({
    type: 'messagesWindow',
    conversationId,
    messages: res.messages,
    hasMore: res.hasMore,
    hasNewer: false,
  })
  markRead(conversationId, res.messages.at(-1)?.id)
}

/** Accepts "#message-<id>" and "#/c/<conversationId>/message-<id>". */
function parseMessageHash(hash: string): { conversationId: number | null; messageId: number } | null {
  const m = /^#(?:\/c\/(\d+)\/)?message-(\d+)$/.exec(hash)
  if (!m) return null
  return { conversationId: m[1] ? Number(m[1]) : null, messageId: Number(m[2]) }
}

function jumpFromHash(hash: string): void {
  const parsed = parseMessageHash(hash)
  if (!parsed) return
  let conversationId = parsed.conversationId
  if (conversationId === null) {
    // Without a conversation id, only a message that is already loaded can be found.
    const s = store.getState()
    conversationId =
      Object.keys(s.messages)
        .map(Number)
        .find((cid) => s.messages[cid]?.items.some((m) => m.id === parsed.messageId)) ?? null
    if (conversationId === null) return
  }
  jumpTo(conversationId, parsed.messageId).catch(() => {})
}

/**
 * Runs once after a page load with a signed-in user: follows a message link. Restoring the last open
 * conversation (per account, in localStorage) is done by useRouting, which also handles #c/<id> routes.
 */
function restoreOnLoad(): void {
  if (parseMessageHash(window.location.hash)) jumpFromHash(window.location.hash)
}
// ---- end v3:SCROLL ----

/** On sign-out the next reload must not reopen this account's last chat, and its unsent drafts are removed. */
function forgetLastConversation(): void {
  const id = store.getState().me?.id
  if (id === undefined) return
  clearLastConversation(id)
  clearDraftsFor(id)
}

function currentMe(): Me {
  const me = store.getState().me
  if (!me) throw new Error('Not signed in')
  return me
}

// ---- v3:COMPOSER ----
interface SendInput {
  body: string
  replyToId?: number
  attachment?: Attachment
  /** Send effect for just this message. */
  fx?: string
}

/** Inputs of messages still pending or failed, keyed by clientId, so Retry re-sends the same request. */
const pendingSends = new Map<string, { conversationId: number; input: SendInput }>()
/** Per-conversation chain: optimistic messages reach the server one after another, in the order sent. */
const sendChains = new Map<number, Promise<void>>()
let tempIdSeq = -1

/** crypto.randomUUID exists only in secure contexts, so fall back for plain-HTTP LAN access. */
export function newClientId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function enqueueSend(conversationId: number, task: () => Promise<void>): Promise<void> {
  const run = (sendChains.get(conversationId) ?? Promise.resolve()).then(task)
  sendChains.set(conversationId, run.catch(() => {}))
  return run
}

function buildPending(conversationId: number, me: Me, clientId: string, input: SendInput): Message {
  const target =
    input.replyToId === undefined
      ? undefined
      : store.getState().messages[conversationId]?.items.find((m) => m.id === input.replyToId)
  return {
    id: tempIdSeq--,
    conversationId,
    userId: me.id,
    author: me,
    body: input.body,
    replyTo: target
      ? { id: target.id, body: target.deleted ? '' : target.body, author: { id: target.author.id, displayName: target.author.displayName } }
      : null,
    attachment: input.attachment ?? null,
    createdAt: Date.now(),
    editedAt: null,
    deleted: false,
    reactions: [],
    mentions: [],
    poll: null,
    pinned: null,
    forwarded: false,
    clientId,
    fx: input.fx ?? null,
    pending: true,
    failed: false,
    error: null,
  }
}

/**
 * POSTs one optimistic message. Resolves once the server has it. A policy refusal rejects (after the
 * pending copy is removed) when restoreOnRefusal is set, so the composer can give the draft back; any
 * other failure leaves a failed copy in the thread with Retry and Discard.
 */
async function postPending(conversationId: number, clientId: string, input: SendInput, restoreOnRefusal: boolean): Promise<void> {
  const myId = currentMe().id
  let message: Message
  try {
    ;({ message } = await api.sendMessage(conversationId, { ...input, clientId }))
  } catch (err) {
    if (restoreOnRefusal && isPolicyRejection(err)) {
      pendingSends.delete(clientId)
      store.dispatch({ type: 'pendingRemove', conversationId, clientId })
      throw err
    }
    store.dispatch({
      type: 'pendingPatch',
      conversationId,
      clientId,
      patch: { pending: false, failed: true, error: describeSendError(err) },
    })
    return
  }
  pendingSends.delete(clientId)
  store.dispatch({ type: 'pendingRemove', conversationId, clientId })
  store.dispatch({ type: 'messageArrived', message, myId, countUnread: false })
  markRead(conversationId, message.id)
}
// ---- end v3:COMPOSER ----

/** Every user-facing state change goes through here. Components call these and read the store. */
export const actions = {
  async bootstrap(): Promise<void> {
    let user: Me | null = null
    const list = early()
    try {
      const res = await api.me()
      user = res.user
      setLatestAnnouncementId(res.latestAnnouncementId) // ---- announcements ----
      setStaffWaiting(res.staffWaiting ?? 0)
    } catch {
      user = null
    }
    store.dispatch({ type: 'me', me: user })
    if (user) { await afterAuth(await list); void joinGroupLink(false) } else setHere(false)
    // ---- v3:SCROLL ----
    if (user) restoreOnLoad()
    // ---- end v3:SCROLL ----
  },

  async login(username: string, password: string): Promise<void> {
    void requestNotificationPermission()
    const { user, latestAnnouncementId } = await api.login({ username, password })
    store.dispatch({ type: 'me', me: user })
    setLatestAnnouncementId(latestAnnouncementId) // ---- announcements ----
    await afterAuth()
    void joinGroupLink(false)
  },

  // ---- v3:SHELL ----
  async register(username: string, password: string, displayName?: string, inviteCode?: string, avatarColor?: string): Promise<void> {
    void requestNotificationPermission()
    const ref = savedRef()
    const { user, latestAnnouncementId } = await api.register({
      username,
      password,
      ...(displayName ? { displayName } : {}),
      ...(inviteCode ? { inviteCode } : {}),
      ...(avatarColor ? { avatarColor } : {}),
      ...(ref ? { ref } : {}),
    })
    clearRef()
    store.dispatch({ type: 'me', me: user })
    setLatestAnnouncementId(latestAnnouncementId) // ---- announcements ----
    await afterAuth()
    void joinGroupLink(true)
  },

  async logout(): Promise<void> {
    await flushPrefsSync() // ---- prefs ----
    try {
      await api.logout()
    } catch {
      // Clear local state regardless.
    }
    stopPrefsSync() // ---- prefs ----
    forgetLastConversation()
    setHere(false)
    store.dispatch({ type: 'me', me: null })
  },

  /** Drops the session locally (used after deleting the account). */
  clearSession(): void {
    stopPrefsSync() // ---- prefs ----
    forgetLastConversation()
    setHere(false)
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
  /** First connect: fetch only what changed between loading the list and the live connection joining. */
  async catchUpList(): Promise<void> {
    if (!listAt) return refreshConversations()
    if (viewAsActive()) return
    const { conversations } = await api.listConversations(listAt - 10_000)
    for (const conversation of conversations) store.dispatch({ type: 'upsertConversation', conversation })
    const myId = store.getState().me?.id
    if (myId !== undefined && conversations.length) reportDeliveredFor(conversations, myId)
  },

  async resync(): Promise<void> {
    await refreshConversations().catch(() => {})
    const id = store.getState().activeId
    if (id === null) return
    // ---- v3:SCROLL ----
    // A jumped window only grows downward; reloading the newest page would leave a gap.
    if (store.getState().messages[id]?.hasNewer) {
      await catchUpNewer(id)
      return
    }
    // ---- end v3:SCROLL ----
    // After a long offline gap the newest page may not touch what is loaded: merging would leave a hole in the thread.
    const before = store.getState().messages[id]?.items.findLast((m) => m.id > 0)?.id
    const msgs = await api
      .listMessages(id, { limit: PAGE_SIZE })
      .then((res) => {
        if (before !== undefined && res.hasMore && res.messages.length > 0 && res.messages[0].id > before) {
          store.dispatch({ type: 'messagesWindow', conversationId: id, messages: res.messages, hasMore: res.hasMore, hasNewer: false })
        } else {
          store.dispatch({ type: 'messagesLoaded', conversationId: id, messages: res.messages, hasMore: res.hasMore, prepend: false })
        }
        return res.messages
      })
      .catch(() => [] as Message[])
    const last = msgs.at(-1)
    if (last && store.getState().focused) markRead(id, last.id)
  },

  async openConversation(id: number | null): Promise<void> {
    // ---- view as ---- impersonating: load through spectate (read-only); shared/global chats open normally.
    if (id !== null && viewAsActive()) {
      const who = viewAsUser()
      store.dispatch({ type: 'spectateEnd' })
      if (await spectateForced(id, `View as @${who?.username ?? '?'}`)) return
    }
    // ---- v3:SCROLL ----
    if (id !== null && store.getState().activeId !== id) captureUnreadAnchor(id)
    // ---- end v3:SCROLL ----
    store.dispatch({ type: 'setActive', id })
    if (id === null) return
    if (store.getState().messages[id]) {
      // ---- v3:SCROLL ----
      if (store.getState().messages[id]?.hasNewer) {
        void catchUpNewer(id)
        return
      }
      // ---- end v3:SCROLL ----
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
    // ---- spectate ---- the watched conversation pages through the audited admin endpoint (not a member)
    if (isSpectating(conversationId)) {
      const page = await fetchSpectatePage(conversationId, { before: bucket.items[0].id, reason: store.getState().spectate?.reason })
      store.dispatch({ type: 'messagesLoaded', conversationId, messages: page.messages, hasMore: page.hasMore, prepend: true })
      return
    }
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

  // ---- v3:SCROLL ----
  jumpTo,
  jumpToLatest,
  // ---- end v3:SCROLL ----
  markRead,

  // ---- v3:COMPOSER ----
  /**
   * Shows the message at once as pending, then POSTs it with a clientId. Rejects only when the server refuses
   * the message outright (blocklist, slow mode, suspension, size); other failures become a failed message.
   */
  sendMessage(conversationId: number, input: SendInput): Promise<void> {
    const me = currentMe()
    const clientId = newClientId()
    pendingSends.set(clientId, { conversationId, input })
    store.dispatch({ type: 'pendingAdd', message: buildPending(conversationId, me, clientId, input) })
    return enqueueSend(conversationId, () => postPending(conversationId, clientId, input, true))
  },

  /** Re-sends a failed message with the same clientId, so the server returns the copy if the first try landed. */
  retrySend(clientId: string): Promise<void> {
    const pending = pendingSends.get(clientId)
    if (!pending) return Promise.resolve()
    const { conversationId, input } = pending
    store.dispatch({ type: 'pendingPatch', conversationId, clientId, patch: { pending: true, failed: false, error: null } })
    return enqueueSend(conversationId, () => postPending(conversationId, clientId, input, false)).catch(() => {})
  },

  /** Drops a failed message from the thread. Its text is gone; the draft was not restored. */
  discardFailed(clientId: string): void {
    const pending = pendingSends.get(clientId)
    if (!pending) return
    pendingSends.delete(clientId)
    store.dispatch({ type: 'pendingRemove', conversationId: pending.conversationId, clientId })
  },
  // ---- end v3:COMPOSER ----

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

// ---- v3:SCROLL ----
// Any module can request a jump: window.dispatchEvent(new CustomEvent('sillychat:jump', {detail: {conversationId, messageId}})).
if (typeof window !== 'undefined') {
  window.addEventListener('sillychat:jump', (event) => {
    const detail = (event as CustomEvent<{ conversationId?: unknown; messageId?: unknown }>).detail
    if (!detail || typeof detail.conversationId !== 'number' || typeof detail.messageId !== 'number') return
    jumpTo(detail.conversationId, detail.messageId).catch(() => {})
  })
  window.addEventListener('hashchange', () => jumpFromHash(window.location.hash))
}
// ---- end v3:SCROLL ----
