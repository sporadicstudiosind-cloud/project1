import { actions } from './actions'
import { handleMention, type MentionPayload } from './featureActions'
// ---- v3:NOTIF ----
import { notifyIncomingMessage, startNotifications } from './notify'
// ---- end v3:NOTIF ----
import { bindModerationRealtime } from './modstate'
import { bindAnnouncementRealtime } from './announce' // ---- announcements ----
// ---- v4:CLIENT-ADMIN ----
import { bindPowers } from './powers'
import { bindStaffActions } from './components/admin/staffActions'
// ---- end v4:CLIENT-ADMIN ----
import { reportDelivered } from './receipts'
import { bindSpectateRealtime } from './spectate' // ---- spectate ----
import { socket } from './socket'
import { store, TYPING_TTL_MS } from './store'
import type { Conversation, Message, PublicUser, UserStatus } from './types'

interface TypingPayload {
  conversationId: number
  userId: number
  displayName: string
  isTyping: boolean
}

interface PresencePayload {
  userId: number
  online?: boolean
  status?: UserStatus
  lastSeen?: number | null
}

/**
 * Wires socket.io events into the store. Returns a cleanup that unbinds everything
 * and disconnects. Called while the user is authenticated.
 */
export function startRealtime(): () => void {
  let connectedBefore = false

  const onConnect = () => {
    // First connect also asks for changes: anything created between the initial load and the socket joining is otherwise missed.
    if (connectedBefore) void actions.resync()
    else void actions.catchUpList().catch(() => {})
    connectedBefore = true
  }

  const onMessageNew = (m: Message) => {
    const s = store.getState()
    const me = s.me
    if (!me) return
    // ---- spectate ---- a watched conversation: show it, but no receipts, notifications, unread counts or list fetch
    if (s.spectate?.conversation.id === m.conversationId && !s.conversations[m.conversationId]) {
      store.dispatch({ type: 'messageArrived', message: m, myId: me.id, countUnread: false })
      return
    }
    const conv = s.conversations[m.conversationId]
    // A jumped (non-contiguous) window is not looking at the newest messages: the arrival counts as unread there.
    const isActive = s.activeId === m.conversationId && !s.messages[m.conversationId]?.hasNewer
    if (!conv) void actions.fetchConversation(m.conversationId)
    if (m.userId !== me.id) reportDelivered(m.conversationId, m.id)

    store.dispatch({ type: 'messageArrived', message: m, myId: me.id, countUnread: !(isActive && s.focused) && m.kind !== 'system' })

    // ---- v3:NOTIF ----
    if (m.userId !== me.id) {
      notifyIncomingMessage(m, { me, conversation: conv, activeConversationId: s.activeId }, () =>
        void actions.openConversation(m.conversationId),
      )
    }
    // ---- end v3:NOTIF ----

    if (isActive && s.focused) actions.markRead(m.conversationId, m.id)
  }

  const onMessageUpdated = (m: Message) => store.dispatch({ type: 'messageUpdated', message: m })
  const onMessageRemoved = (p: { conversationId: number; messageId: number }) =>
    store.dispatch({ type: 'messageRemoved', conversationId: p.conversationId, messageId: p.messageId })

  // A reply was sent or deleted: patch the parent's "N Replies" count in the loaded transcript (no-op when not loaded).
  const onMessageReplies = (p: { conversationId: number; messageId: number; replyCount: number }) => {
    const existing = store.getState().messages[p.conversationId]?.items.find((m) => m.id === p.messageId)
    if (existing && existing.replyCount !== p.replyCount) {
      store.dispatch({ type: 'messageUpdated', message: { ...existing, replyCount: p.replyCount } })
    }
  }

  const onConversationNew = (c: Conversation) => store.dispatch({ type: 'upsertConversation', conversation: c })

  // Room broadcasts carry no per-viewer fields (unread, muted, myRole), so refetch.
  const onConversationUpdated = (c: { id: number }) => void actions.fetchConversation(c.id)

  const onConversationRemoved = (p: { id: number }) => store.dispatch({ type: 'removeConversation', id: p.id })

  const onConversationRead = (p: { conversationId: number; userId: number; messageId: number }) =>
    store.dispatch({ type: 'memberRead', conversationId: p.conversationId, userId: p.userId, messageId: p.messageId })

  const onConversationDelivered = (p: { conversationId: number; userId: number; messageId: number }) =>
    store.dispatch({ type: 'memberDelivered', conversationId: p.conversationId, userId: p.userId, messageId: p.messageId })

  const onTyping = (p: TypingPayload) =>
    store.dispatch({
      type: 'typing',
      conversationId: p.conversationId,
      userId: p.userId,
      displayName: p.displayName,
      isTyping: p.isTyping,
      at: Date.now(),
    })

  const onPresence = (p: PresencePayload) => store.dispatch({ type: 'presence', ...p })

  const onUserUpdated = (u: PublicUser) => store.dispatch({ type: 'userUpdated', user: u })

  const onMention = (p: MentionPayload) => handleMention(p, () => void actions.openConversation(p.conversationId))

  const onFocus = () => {
    store.dispatch({ type: 'focus', focused: true })
    const id = store.getState().activeId
    if (id !== null) actions.markRead(id)
  }
  const onBlur = () => store.dispatch({ type: 'focus', focused: false })

  // "Focused" means someone is actually looking: the window has focus, the tab is visible, and there was input in the
  // last IDLE_MS. Otherwise a message arriving in the open chat (screen locked, walked away, other window on top)
  // was marked read silently and never showed an unread dot.
  const IDLE_MS = 60_000
  let lastInput = Date.now()
  const attentive = () => document.visibilityState === 'visible' && document.hasFocus()
  const onInput = () => {
    lastInput = Date.now()
    if (!store.getState().focused && attentive()) onFocus()
  }
  const onVisibility = () => {
    if (document.visibilityState !== 'visible') onBlur()
    else if (document.hasFocus()) { lastInput = Date.now(); onFocus() }
  }
  const idleTimer = window.setInterval(() => {
    if (store.getState().focused && (Date.now() - lastInput > IDLE_MS || !attentive())) onBlur()
  }, 10_000)
  const onWindowFocus = () => { lastInput = Date.now(); onFocus() }
  const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const

  // Expire typing indicators (TTL is TYPING_TTL_MS); the reducer returns the same state when nothing changed.
  const expireTimer = window.setInterval(
    () => store.dispatch({ type: 'expireTyping', now: Date.now() }),
    Math.min(1000, TYPING_TTL_MS),
  )

  store.dispatch({ type: 'focus', focused: attentive() })
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('blur', onBlur)
  document.addEventListener('visibilitychange', onVisibility)
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, onInput, { passive: true, capture: true })
  // ---- v3:NOTIF ----
  const stopNotifications = startNotifications(store)
  // ---- end v3:NOTIF ----

  socket.on('connect', onConnect)
  socket.on('message:new', onMessageNew)
  socket.on('message:updated', onMessageUpdated)
  socket.on('message:removed', onMessageRemoved)
  socket.on('message:replies', onMessageReplies)
  socket.on('conversation:new', onConversationNew)
  socket.on('conversation:updated', onConversationUpdated)
  socket.on('conversation:removed', onConversationRemoved)
  socket.on('conversation:read', onConversationRead)
  socket.on('conversation:delivered', onConversationDelivered)
  socket.on('typing', onTyping)
  socket.on('presence', onPresence)
  socket.on('user:updated', onUserUpdated)
  socket.on('mention', onMention)
  const unbindModeration = bindModerationRealtime()
  const unbindAnnouncements = bindAnnouncementRealtime() // ---- announcements ----
  // ---- v4:CLIENT-ADMIN ----
  const unbindStaff = bindStaffActions()
  const unbindPowers = bindPowers()
  // ---- end v4:CLIENT-ADMIN ----
  const unbindSpectate = bindSpectateRealtime() // ---- spectate ----
  socket.connect()

  return () => {
    unbindAnnouncements()
    unbindSpectate()
    unbindModeration()
    // ---- v4:CLIENT-ADMIN ----
    unbindStaff()
    unbindPowers()
    // ---- end v4:CLIENT-ADMIN ----
    socket.off('connect', onConnect)
    socket.off('message:new', onMessageNew)
    socket.off('message:updated', onMessageUpdated)
    socket.off('message:removed', onMessageRemoved)
    socket.off('message:replies', onMessageReplies)
    socket.off('conversation:new', onConversationNew)
    socket.off('conversation:updated', onConversationUpdated)
    socket.off('conversation:removed', onConversationRemoved)
    socket.off('conversation:read', onConversationRead)
    socket.off('conversation:delivered', onConversationDelivered)
    socket.off('typing', onTyping)
    socket.off('presence', onPresence)
    socket.off('user:updated', onUserUpdated)
    socket.off('mention', onMention)
    socket.disconnect()
    window.clearInterval(expireTimer)
    window.removeEventListener('focus', onWindowFocus)
    window.removeEventListener('blur', onBlur)
    document.removeEventListener('visibilitychange', onVisibility)
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onInput, { capture: true })
    window.clearInterval(idleTimer)
    // ---- v3:NOTIF ----
    stopNotifications()
    // ---- end v3:NOTIF ----
  }
}
