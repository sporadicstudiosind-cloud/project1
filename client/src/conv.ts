import { relativeLastSeen } from './format'
import type { Conversation, Message, UserStatus } from './types'

export type PresenceState = 'online' | 'away' | 'dnd' | 'offline'

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

export function colorFor(seed: string): string {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `hsl(${h % 360} 60% 50%)`
}

export function otherMember(conv: Conversation, meId: number) {
  return conv.members.find((m) => m.id !== meId)
}

export function convTitle(conv: Conversation, meId: number): string {
  if (conv.type === 'dm') return otherMember(conv, meId)?.displayName ?? 'Direct message'
  return conv.name ?? 'Group'
}

export function convAvatar(conv: Conversation, meId: number): { name: string; color: string; url: string | null } {
  if (conv.type === 'dm') {
    const other = otherMember(conv, meId)
    if (other) return { name: other.displayName, color: other.avatarColor, url: other.avatarUrl }
    return { name: 'Direct message', color: colorFor('dm'), url: null }
  }
  const name = conv.name ?? 'Group'
  return { name, color: colorFor(name), url: null }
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

export function previewText(conv: Conversation, meId: number): string {
  const msg: Message | null = conv.lastMessage
  if (!msg) return 'No messages yet'
  if (msg.deleted) return 'Message deleted'
  const body = msg.body || (msg.attachment ? `Attachment: ${msg.attachment.name}` : '')
  const who = msg.userId === meId ? 'You' : conv.type === 'group' ? msg.author.displayName : ''
  return who ? `${who}: ${body}` : body
}

export function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt)
}
