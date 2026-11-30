// Where the viewer was reading in each conversation, so a reload (or a discarded tab coming back) returns there.
// Kept in sessionStorage: it is per tab, survives a reload or a tab discard, and is not worth syncing elsewhere.
// Only an anchor is stored (the top visible message and its offset), never message content. When the viewer is
// at the bottom nothing is stored, so the chat opens at the newest message (or the unread divider) as usual.

export interface ScrollAnchor {
  messageId: number
  /** Pixels from the top of the scroller to the top of the anchor message. */
  offset: number
}

const PREFIX = 'sillychat-scroll:'

function key(userId: number, conversationId: number): string {
  return `${PREFIX}${userId}:${conversationId}`
}

export function readScrollAnchor(userId: number, conversationId: number): ScrollAnchor | null {
  try {
    const raw = sessionStorage.getItem(key(userId, conversationId))
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<ScrollAnchor>
    if (!Number.isInteger(v.messageId) || (v.messageId as number) <= 0 || typeof v.offset !== 'number') return null
    return { messageId: v.messageId as number, offset: v.offset }
  } catch {
    return null
  }
}

export function writeScrollAnchor(userId: number, conversationId: number, anchor: ScrollAnchor | null): void {
  try {
    if (anchor === null) sessionStorage.removeItem(key(userId, conversationId))
    else sessionStorage.setItem(key(userId, conversationId), JSON.stringify(anchor))
  } catch {
    // Not remembered: the chat opens at the bottom next time.
  }
}

/** The first confirmed message whose bottom is below the top edge of the scroller. */
export function topVisibleAnchor(el: HTMLElement): ScrollAnchor | null {
  const top = el.getBoundingClientRect().top
  for (const node of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const id = Number(node.dataset.messageId)
    if (!Number.isInteger(id) || id <= 0) continue
    const box = node.getBoundingClientRect()
    if (box.bottom > top) return { messageId: id, offset: box.top - top }
  }
  return null
}
