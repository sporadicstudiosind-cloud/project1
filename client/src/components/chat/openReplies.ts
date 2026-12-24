export const OPEN_REPLIES_EVENT = 'sillychat:open-replies'

export interface OpenRepliesDetail {
  conversationId: number
  messageId: number
}

/** Opens the replies to a message ("N Replies" link, a quoted message, the message menu). The open chat listens. */
export function openReplies(conversationId: number, messageId: number): void {
  window.dispatchEvent(new CustomEvent<OpenRepliesDetail>(OPEN_REPLIES_EVENT, { detail: { conversationId, messageId } }))
}
