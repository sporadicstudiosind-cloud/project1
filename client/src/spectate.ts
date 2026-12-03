import { actions } from './actions'
import { ApiError, errorMessage } from './api'
import { socket } from './socket'
import { fetchSpectatePage } from './spectateApi'
import { store } from './store'
import { toast } from './ui'

// ---- spectate ---- Staff watching a conversation live, read-only and unseen (spectate_conversations).
// Flow: the audited admin endpoint loads the conversation and its newest messages (store.spectate + a message bucket,
// never the sidebar list), then socket spectate:join subscribes this socket; the server answers spectate:status.
// Message events for the conversation then arrive like any other and update the bucket. Leaving (Exit, opening a real
// chat, signing out) sends spectate:leave. A reconnect, or the server ending the session with `recheck` (a role or
// permission change), re-opens through the endpoint, which checks the permission and the owner's switch again.

/** Window event any part of the app can dispatch to start spectating (the admin console does). */
export const SPECTATE_EVENT = 'sillychat:spectate'
export interface SpectateRequest { conversationId: number; reason?: string }
export function requestSpectate(detail: SpectateRequest): void {
  window.dispatchEvent(new CustomEvent<SpectateRequest>(SPECTATE_EVENT, { detail }))
}

export const spectatingId = (): number | null => store.getState().spectate?.conversation.id ?? null

/** Loads the conversation over the audited endpoint and subscribes this socket. Members just open the chat. */
export async function startSpectate(conversationId: number, reason?: string): Promise<void> {
  if (store.getState().conversations[conversationId]) {
    await actions.openConversation(conversationId)
    return
  }
  let page
  try {
    page = await fetchSpectatePage(conversationId, { reason })
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      await actions.refreshConversations().catch(() => {})
      if (store.getState().conversations[conversationId]) await actions.openConversation(conversationId)
      return
    }
    throw err
  }
  if (!page.conversation) throw new Error('Conversation not found')
  store.dispatch({ type: 'spectateStart', conversation: page.conversation, reason })
  store.dispatch({ type: 'messagesWindow', conversationId, messages: page.messages, hasMore: page.hasMore, hasNewer: false })
  socket.emit('spectate:join', { conversationId })
}

/** ---- view as ---- Spectate even when the conversation is in the (impersonated) sidebar. False when we are a member (409). */
export async function spectateForced(conversationId: number, reason?: string): Promise<boolean> {
  let page
  try {
    page = await fetchSpectatePage(conversationId, { reason })
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) return false
    throw err
  }
  if (!page.conversation) throw new Error('Conversation not found')
  store.dispatch({ type: 'spectateStart', conversation: page.conversation, reason })
  store.dispatch({ type: 'messagesWindow', conversationId, messages: page.messages, hasMore: page.hasMore, hasNewer: false })
  socket.emit('spectate:join', { conversationId })
  return true
}

export function stopSpectate(): void {
  store.dispatch({ type: 'spectateEnd' })
}

/** Re-opens the current session (after a reconnect or a permission re-check); ends it when no longer allowed. */
async function reopen(): Promise<void> {
  const current = store.getState().spectate
  if (!current) return
  try {
    await startSpectate(current.conversation.id, current.reason)
  } catch (err) {
    if (store.getState().spectate?.conversation.id === current.conversation.id) {
      store.dispatch({ type: 'spectateEnd', id: current.conversation.id })
      toast.error(`Stopped spectating: ${errorMessage(err)}`)
    }
  }
}

/** Socket wiring; started with realtime. Returns the cleanup. */
export function bindSpectateRealtime(): () => void {
  let connectedBefore = false
  const onConnect = () => {
    if (connectedBefore) void reopen()
    connectedBefore = true
  }
  const onStatus = (p: { conversationId: number; active: boolean; error?: string; recheck?: boolean }) => {
    if (p.active || p.conversationId !== spectatingId()) return
    if (p.recheck) {
      void reopen()
      return
    }
    store.dispatch({ type: 'spectateEnd', id: p.conversationId })
    if (p.error) toast.error(`Stopped spectating: ${p.error}`)
  }
  // Leaving the spectated conversation (Exit, a real chat, sign-out) unsubscribes the socket.
  let watched = spectatingId()
  const unsubscribe = store.subscribe(() => {
    const now = spectatingId()
    if (now === watched) return
    if (watched !== null) socket.emit('spectate:leave', { conversationId: watched })
    watched = now
  })
  socket.on('connect', onConnect)
  socket.on('spectate:status', onStatus)
  return () => {
    unsubscribe()
    socket.off('connect', onConnect)
    socket.off('spectate:status', onStatus)
    if (watched !== null) store.dispatch({ type: 'spectateEnd' })
  }
}
