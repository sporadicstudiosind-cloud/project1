import { relativeLastSeen } from './format'
import type { Conversation, CustomStatus, Message, NotifyLevel, PublicUser, UserStatus } from './types'

export type PresenceState = 'online' | 'away' | 'dnd' | 'offline'

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  // Split by user-perceived characters so emoji and accents are never cut in half (no "W\uFFFD").
  const chars = (s: string) => {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter
    return Seg ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment) : Array.from(s)
  }
  const isWordy = (c: string) => /[\p{L}\p{N}]/u.test(c)
  const words = parts.filter((w) => isWordy(chars(w)[0] ?? ''))
  const use = words.length ? words : parts
  if (use.length === 1) return chars(use[0]).slice(0, 2).join('').toUpperCase()
  return (chars(use[0])[0] + chars(use[use.length - 1])[0]).toUpperCase()
}

export function colorFor(seed: string): string {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `hsl(${h % 360} 60% 50%)`
}

export function otherMember(conv: Conversation, meId: number) {
  return conv.members.find((m) => m.id !== meId)
}

/** A member's shown name inside a conversation: their nickname there, else their display name. */
export function memberName(m: { displayName: string; nickname?: string | null }): string {
  return m.nickname?.trim() || m.displayName
}

/** The name to show for a user id inside a conversation (nickname, else display name, else the fallback). */
export function nameIn(conv: Conversation, userId: number, fallback: string): string {
  const m = conv.members.find((x) => x.id === userId)
  return m ? memberName(m) : fallback
}

export function convTitle(conv: Conversation, meId: number): string {
  if (conv.type === 'dm') {
    const o = otherMember(conv, meId)
    return o ? memberName(o) : 'Direct message'
  }
  return conv.name ?? 'Group'
}

export function convAvatar(conv: Conversation, meId: number): { name: string; color: string; url: string | null } {
  if (conv.type === 'dm') {
    const other = otherMember(conv, meId)
    if (other) return { name: memberName(other), color: other.avatarColor, url: other.avatarUrl }
    return { name: 'Direct message', color: colorFor('dm'), url: null }
  }
  const name = conv.name ?? 'Group'
  return { name, color: colorFor(name), url: conv.avatarUrl ?? null }
}

export function presenceState(u: { online: boolean; status: UserStatus }): PresenceState {
  if (!u.online) return 'offline'
  if (u.status === 'away') return 'away'
  if (u.status === 'dnd') return 'dnd'
  return 'online'
}

export function presenceLabel(u: { online: boolean; status: UserStatus; lastSeen: number | null }): string {
  switch (presenceState(u)) {
    case 'online':
      return 'Online'
    case 'away':
      return 'Away'
    case 'dnd':
      return 'Do not disturb'
    case 'offline':
      return relativeLastSeen(u.lastSeen)
  }
}

/** The user's custom status if it is still live (the server nulls expired ones; this guards clock skew). */
export function activeCustomStatus(user: Pick<PublicUser, 'customStatus'> | undefined, now = Date.now()): CustomStatus | null {
  const cs = user?.customStatus
  if (!cs || !(cs.text || cs.emoji)) return null
  if (cs.expiresAt !== null && cs.expiresAt <= now) return null
  return cs
}

// ---- notification levels ----

export const NOTIFY_LABEL: Record<NotifyLevel, string> = {
  all: 'All messages',
  mentions: 'Mentions only',
  none: 'Nothing',
}

export function notifyLevel(conv: Conversation): NotifyLevel {
  if (conv.notify) return conv.notify
  return conv.muted ? 'none' : 'all'
}

// ---- folders ----

export type SidebarTab = 'all' | 'unread' | 'dms' | 'groups'
export const SIDEBAR_TABS: SidebarTab[] = ['all', 'unread', 'dms', 'groups']

export function tabMatches(conv: Conversation, tab: SidebarTab, mentioned: boolean): boolean {
  switch (tab) {
    case 'all':
      return true
    case 'unread':
      return conv.unreadCount > 0 || mentioned
    case 'dms':
      return conv.type === 'dm'
    case 'groups':
      return conv.type === 'group'
  }
}

// ---- previews ----

/**
 * Removes markdown syntax so a message reads as plain text in a one-line preview.
 * Keeps the words of code blocks and links; drops fences, emphasis markers, quote and list markers.
 */
export function stripMarkdown(src: string): string {
  return src
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/\*\*|__|~~|\*/g, '')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface PreviewParts {
  /** "You" or an author name, shown before the text in groups. Empty when none. */
  who: string
  /** The preview text, already plain (no markdown). */
  text: string
  /** Set for previews that describe an attachment or message kind, so the row can style them. */
  kind: 'text' | 'photo' | 'voice' | 'file' | 'poll' | 'forwarded' | 'hidden' | 'deleted' | 'empty' | 'system'
}

function attachmentLabel(msg: Message): { text: string; kind: PreviewParts['kind'] } | null {
  const a = msg.attachment
  if (!a) return null
  const type = (a.type || '').toLowerCase()
  const name = a.name || ''
  if (type.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic|avif)$/i.test(name)) return { text: '📷 Photo', kind: 'photo' }
  if (type.startsWith('audio/') || /\.(webm|ogg|mp3|m4a|wav)$/i.test(name)) return { text: '🎤 Voice message', kind: 'voice' }
  return { text: `📎 ${name || 'File'}`, kind: 'file' }
}

/** Structured preview of a conversation's last message. `previewText` flattens it. */
export function previewParts(conv: Conversation, meId: number): PreviewParts {
  const msg: Message | null = conv.lastMessage
  if (!msg) return { who: '', text: 'No messages yet', kind: 'empty' }
  if (msg.deleted) return { who: '', text: 'Message deleted', kind: 'deleted' }
  if (msg.moderation?.hidden) return { who: '', text: 'Message hidden by moderation', kind: 'hidden' }

  const who = msg.kind === 'system' ? '' : msg.userId === meId ? 'You' : conv.type === 'group' ? nameIn(conv, msg.userId, msg.author.displayName) : ''
  const body = stripMarkdown(msg.body || '')

  if (msg.poll) {
    return { who, text: `📊 Poll: ${msg.poll.question}`, kind: 'poll' }
  }

  let content: string
  let kind: PreviewParts['kind'] = 'text'
  const att = attachmentLabel(msg)
  if (body && att && att.kind === 'photo') {
    content = `📷 ${body}`
    kind = 'photo'
  } else if (body) {
    content = body
  } else if (att) {
    content = att.text
    kind = att.kind
  } else {
    content = ''
    kind = 'empty'
  }

  if (msg.forwarded) {
    return { who, text: content ? `↪ Forwarded: ${content}` : '↪ Forwarded', kind: 'forwarded' }
  }
  if (msg.kind === 'system') kind = 'system'
  return { who, text: content, kind }
}

export function previewText(conv: Conversation, meId: number): string {
  const p = previewParts(conv, meId)
  return p.who && p.text ? `${p.who}: ${p.text}` : p.text
}

export function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt)
}
