import { convTitle } from './conv'
import { startUnreadBadge } from './notifications/badge'
import { notificationPreview, shouldNotify, type NotifyDecision, type RuleMessage } from './notifications/rules'
import { getNotifSettings, type NotifSettings } from './notifications/settings'
import { playNotificationSound } from './notifications/sound'
import type { State } from './store'
import type { Conversation, Message } from './types'
import { pushPing } from './components/InAppPings'

/**
 * Desktop notifications and the chime for incoming messages and @mentions. Decisions live in
 * notifications/rules.ts; this module shows what the decision says.
 */

/** Window event fired when a notification is clicked, after the conversation has been opened. */
export const JUMP_EVENT = 'sillychat:jump'

export interface JumpDetail {
  conversationId: number
  messageId: number
}

/** Asks for desktop notification permission once. Must be called from a user gesture to be shown. */
export async function requestNotificationPermission(): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  try {
    await Notification.requestPermission()
  } catch {
    // Some browsers reject the request; notifications simply stay off.
  }
}

interface Context {
  me: { id: number }
  conversation: Conversation | null | undefined
  activeConversationId: number | null
}

/** Message ids already notified, so a mention arriving as message:new and as 'mention' shows once. */
const HANDLED_LIMIT = 300
const handled = new Set<number>()

function markHandled(messageId: number): void {
  handled.add(messageId)
  if (handled.size > HANDLED_LIMIT) {
    const oldest = handled.values().next().value
    if (oldest !== undefined) handled.delete(oldest)
  }
}

/** Open desktop notification per conversation, and how many messages it stands for. */
const live = new Map<number, { notification: Notification; count: number }>()

function clearConversation(conversationId: number): void {
  const entry = live.get(conversationId)
  if (!entry) return
  entry.notification.close()
  live.delete(conversationId)
}

/** App name for the notification title: the application-name meta, else the document title without a "(n) " unread prefix. */
function appName(): string {
  if (typeof document === 'undefined') return 'SillyChat'
  const meta = document.querySelector<HTMLMetaElement>('meta[name="application-name"]')
  const fromMeta = meta?.content.trim()
  if (fromMeta) return fromMeta
  const fromTitle = document.title.replace(/^\(\d+\)\s*/, '').trim()
  return fromTitle || 'SillyChat'
}

interface Presentation {
  senderId?: number
  conversation: Conversation
  me: { id: number }
  sender: string
  preview: string
  messageId: number
  isMention: boolean
  settings: NotifSettings
  decision: NotifyDecision
  onOpen: () => void
}

function present(p: Presentation): void {
  if (p.decision.sound) playNotificationSound(p.settings.volume)
  if (p.decision.inApp) {
    const isGroupConv = p.conversation.type === 'group'
    const author = (p.conversation.members ?? []).find((m) => m.id === p.senderId)
    pushPing({
      conversationId: p.conversation.id,
      messageId: p.messageId,
      title: isGroupConv ? convTitle(p.conversation, p.me.id) : p.sender,
      sender: isGroupConv ? p.sender : null,
      preview: p.preview,
      mention: p.isMention,
      color: author?.avatarColor ?? '#64748b',
      avatarUrl: author?.avatarUrl ?? null,
      avatarName: p.sender,
      onOpen: () => {
        p.onOpen()
        window.dispatchEvent(new CustomEvent<JumpDetail>(JUMP_EVENT, { detail: { conversationId: p.conversation.id, messageId: p.messageId } }))
      },
    })
  }
  if (!p.decision.desktop) return
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return

  const conv = p.conversation
  const isGroup = conv.type === 'group'
  const where = isGroup ? convTitle(conv, p.me.id) : p.sender
  const title = `${where} · ${appName()}`
  const line = p.isMention
    ? `${p.sender} mentioned you: ${p.preview}`
    : isGroup
      ? `${p.sender}: ${p.preview}`
      : p.preview

  const previous = live.get(conv.id)
  const count = (previous?.count ?? 0) + 1
  const body = (count > 1 ? `${line} (${count} new)` : line).slice(0, 140)

  try {
    // One notification per conversation: a later message replaces the earlier one via the tag.
    // The chime is ours, so the OS sound is suppressed to avoid a double alert.
    const n = new Notification(title, { body, tag: `sillychat-conv-${conv.id}`, silent: true })
    n.onclick = () => {
      window.focus()
      n.close()
      p.onOpen()
      window.dispatchEvent(
        new CustomEvent<JumpDetail>(JUMP_EVENT, { detail: { conversationId: conv.id, messageId: p.messageId } }),
      )
    }
    live.set(conv.id, { notification: n, count })
  } catch {
    // The Notification constructor can throw in embedded or sandboxed contexts.
  }
}

/**
 * Called for each incoming message:new (not our own). Mentions are handled by notifyMention when the
 * 'mention' event arrives; whichever comes first notifies, and the other is skipped.
 */
export function notifyIncomingMessage(message: Message, ctx: Context, onOpen: () => void): void {
  if (!ctx.conversation || handled.has(message.id)) return
  const settings = getNotifSettings()
  const decision = shouldNotify({
    message,
    conversation: ctx.conversation,
    me: ctx.me,
    isMention: false,
    documentHidden: typeof document !== 'undefined' && document.hidden,
    activeConversationId: ctx.activeConversationId,
    settings,
  })
  if (!decision.desktop && !decision.sound && !decision.inApp) return
  markHandled(message.id)
  present({
    conversation: ctx.conversation,
    me: ctx.me,
    sender: message.author?.displayName ?? 'Someone',
    senderId: message.userId,
    preview: notificationPreview(message, settings.previews),
    messageId: message.id,
    isMention: false,
    settings,
    decision,
    onOpen,
  })
}

export interface MentionEvent {
  conversationId: number
  messageId: number
  from: { id: number; displayName: string }
}

/**
 * Called for the socket 'mention' event. `message` is the loaded copy of the mentioned message, if any;
 * without it the preview falls back to "New message".
 */
export function notifyMention(
  event: MentionEvent,
  ctx: Context & { message?: Message | null },
  onOpen: () => void,
): void {
  if (!ctx.conversation || handled.has(event.messageId)) return
  const settings = getNotifSettings()
  const ruleMessage: RuleMessage = ctx.message ?? {
    id: event.messageId,
    conversationId: event.conversationId,
    userId: event.from.id,
    author: { displayName: event.from.displayName },
  }
  const decision = shouldNotify({
    message: ruleMessage,
    conversation: ctx.conversation,
    me: ctx.me,
    isMention: true,
    documentHidden: typeof document !== 'undefined' && document.hidden,
    activeConversationId: ctx.activeConversationId,
    settings,
  })
  if (!decision.desktop && !decision.sound && !decision.inApp) return
  markHandled(event.messageId)
  present({
    conversation: ctx.conversation,
    me: ctx.me,
    sender: event.from.displayName,
    senderId: event.from.id,
    preview: notificationPreview(ruleMessage, settings.previews),
    messageId: event.messageId,
    isMention: true,
    settings,
    decision,
    onOpen,
  })
}

/**
 * Starts the favicon badge and clears a conversation's notifications once it is opened. Call when the
 * user is signed in; the returned cleanup stops everything and restores the icon.
 */
export function startNotifications(store: { getState(): State; subscribe(listener: () => void): () => void }): () => void {
  const stopBadge = startUnreadBadge(store)
  let prevActive = store.getState().activeId
  const stopWatch = store.subscribe(() => {
    const active = store.getState().activeId
    if (active === prevActive) return
    prevActive = active
    if (active !== null) clearConversation(active)
  })
  return () => {
    stopWatch()
    stopBadge()
    for (const id of [...live.keys()]) clearConversation(id)
    handled.clear()
  }
}
