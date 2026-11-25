import { getNotifSettings, type DndSchedule, type NotifSettings } from './settings'

/**
 * Pure notification decisions. No DOM access except through the inputs, so it can be tested in Node.
 */

export type NotifyLevel = 'all' | 'mentions' | 'none'

/** The fields of a conversation these rules read. `Conversation` satisfies this structurally. */
export interface RuleConversation {
  /** Per-conversation level (server field). Absent on older payloads. */
  notify?: NotifyLevel
  /** Legacy boolean; used only when `notify` is absent or invalid. muted means 'none'. */
  muted?: boolean
}

/** The fields of a message these rules read. `Message` satisfies this structurally. */
export interface RuleMessage {
  id?: number
  conversationId: number
  userId: number
  kind?: 'user' | 'system'
  deleted?: boolean
  body?: string
  attachment?: { name: string } | null
  moderation?: { hidden: boolean } | null
  author?: { displayName: string }
}

export interface ShouldNotifyInput {
  message: RuleMessage
  conversation: RuleConversation | null | undefined
  me: { id: number; status?: string } | null
  /** The message mentions me (from the 'mention' socket event or the message body). */
  isMention: boolean
  /** document.hidden: the tab is in the background or the window is minimised. */
  documentHidden: boolean
  activeConversationId: number | null
  /** Defaults to the stored settings. */
  settings?: NotifSettings
  /** Defaults to the current time. */
  now?: Date
}

export interface NotifyDecision {
  /** Show a desktop notification. */
  desktop: boolean
  /** Play the chime. */
  sound: boolean
  /** Show the in-app ping (tab visible, another chat open). */
  inApp?: boolean
}

const SILENT: NotifyDecision = { desktop: false, sound: false }

/** The conversation's effective level. A valid `notify` wins; otherwise the legacy `muted` flag decides. */
export function effectiveLevel(conv: RuleConversation): NotifyLevel {
  if (conv.notify === 'all' || conv.notify === 'mentions' || conv.notify === 'none') return conv.notify
  return conv.muted ? 'none' : 'all'
}

function minutesOf(time: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/**
 * True when `now` falls inside the quiet-hours window. `from` is inclusive and `to` exclusive.
 * A window where from > to crosses midnight (22:00 to 07:00). from === to, or an invalid time, means no window.
 */
export function isInDndWindow(dnd: DndSchedule, now: Date): boolean {
  if (!dnd.enabled) return false
  const start = minutesOf(dnd.from)
  const end = minutesOf(dnd.to)
  if (start === null || end === null || start === end) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  return start < end ? cur >= start && cur < end : cur >= start || cur < end
}

// ---- emoji ----
const keywordRegexCache = new Map<string, RegExp | null>()
function keywordRegex(word: string): RegExp | null {
  const key = word.toLowerCase()
  if (keywordRegexCache.has(key)) return keywordRegexCache.get(key) ?? null
  let re: RegExp | null = null
  try {
    // Whole word: not preceded or followed by a letter, digit or underscore.
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu')
  } catch {
    re = null
  }
  if (keywordRegexCache.size > 200) keywordRegexCache.clear()
  keywordRegexCache.set(key, re)
  return re
}

/** True when the text contains any keyword as a whole word, case-insensitively. Pure. */
export function matchesKeyword(text: string | undefined | null, keywords: readonly string[] | undefined): boolean {
  if (!text || !keywords?.length) return false
  return keywords.some((k) => {
    const re = k.trim() ? keywordRegex(k.trim()) : null
    return !!re && re.test(text)
  })
}
// ---- end emoji ----

/**
 * Decides whether an incoming message should produce a desktop notification and/or a sound.
 * Rules, in order: own messages and system or deleted messages never notify; a conversation the user
 * is looking at (active and the document visible) never notifies; level 'none' never notifies, even for
 * mentions; level 'mentions' (or the global mentions-only setting) notifies only for mentions; quiet
 * hours silence everything. Desktop notifications appear only while the document is hidden, as before;
 * sound plays whenever the message is not suppressed.
 */
export function shouldNotify(input: ShouldNotifyInput): NotifyDecision {
  const { message, conversation, me } = input
  if (!me || !conversation) return SILENT
  // Do not disturb (presence status): no sound, no desktop notification, no in-app pop-up.
  if (me.status === 'dnd') return SILENT
  if (message.userId === me.id) return SILENT
  if (message.deleted || message.kind === 'system') return SILENT
  if (input.activeConversationId === message.conversationId && !input.documentHidden) return SILENT

  const level = effectiveLevel(conversation)
  if (level === 'none') return SILENT

  const settings = input.settings ?? getNotifSettings()
  // ---- emoji ---- a keyword hit counts as a mention (but never overrides level 'none', handled above)
  const mentioned = input.isMention || matchesKeyword(message.body, settings.keywords)
  if ((level === 'mentions' || settings.mentionsOnlyGlobal) && !mentioned) return SILENT
  if (isInDndWindow(settings.dnd, input.now ?? new Date())) return SILENT

  return {
    desktop: settings.desktop && input.documentHidden,
    inApp: settings.inApp !== false && !input.documentHidden,
    sound: settings.sound && settings.volume > 0,
  }
}

/** Notification body text. Moderation-hidden messages and previews-off never show the message text. */
export function notificationPreview(message: RuleMessage, previews: boolean): string {
  if (!previews || message.moderation?.hidden) return 'New message'
  if (message.body) return message.body
  if (message.attachment) return `Sent ${message.attachment.name}`
  return 'New message'
}

export interface BadgeState {
  conversations: Record<number, RuleConversation & { unreadCount: number }>
  mentioned: Record<number, true>
}

/**
 * Unread count for the favicon badge. Conversations at level 'all' count their unread messages;
 * conversations at 'mentions' (or every conversation when mentionsOnly is set) count one per pending
 * mention; level 'none' counts nothing.
 */
export function unreadBadgeCount(state: BadgeState, mentionsOnly = false): number {
  let total = 0
  for (const [id, conv] of Object.entries(state.conversations)) {
    const level = effectiveLevel(conv)
    if (level === 'none') continue
    if (level === 'mentions' || mentionsOnly) {
      if (state.mentioned[Number(id)]) total += 1
      continue
    }
    total += conv.unreadCount
  }
  return total
}
