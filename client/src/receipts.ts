import { socket } from './socket'
import type { Conversation, Member, Message } from './types'

export type ReceiptState = 'sent' | 'delivered' | 'read'

/** Tells the server this client has received a message. The server ignores stale or own ids. */
export function reportDelivered(conversationId: number, messageId: number): void {
  socket.emit('message:delivered', { conversationId, messageId })
}

/** After conversations load (initial load, resync, reconnect): mark each latest message not mine as delivered. */
export function reportDeliveredFor(conversations: Conversation[], myId: number): void {
  for (const c of conversations) {
    const last = c.lastMessage
    if (last && last.userId !== myId) reportDelivered(c.id, last.id)
  }
}

/** The other members of a conversation (everyone who can receive my messages). */
export function recipients(conv: Conversation, myId: number): Member[] {
  return conv.members.filter((m) => m.id !== myId)
}

/**
 * State of one of my messages. Read needs every other member to have read it; delivered needs every
 * other member to have it. `readReceiptsOn` is my own setting: when off, blue ticks are never shown.
 */
export function receiptState(msg: Message, conv: Conversation, myId: number, readReceiptsOn: boolean): ReceiptState {
  const others = recipients(conv, myId)
  if (others.length === 0) return 'sent'
  if (readReceiptsOn && others.every((m) => m.lastReadMessageId >= msg.id)) return 'read'
  if (others.every((m) => m.lastDeliveredMessageId >= msg.id)) return 'delivered'
  return 'sent'
}
