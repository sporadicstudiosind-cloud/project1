// Hand-off from the moderation queue to the transcript: "Open in context" stores the flagged
// message here, then the console switches to Conversations. The transcript takes it on mount.
// Module state (not storage) on purpose: it only ever lives for the moment between two clicks.

let pending: { conversationId: number; messageId: number } | null = null

export function requestTranscriptFocus(conversationId: number, messageId: number | null | undefined): void {
  pending = messageId ? { conversationId, messageId } : null
}

/** Returns the message to centre on for this conversation, once. */
export function takeTranscriptFocus(conversationId: number): number | null {
  if (!pending || pending.conversationId !== conversationId) return null
  const id = pending.messageId
  pending = null
  return id
}
