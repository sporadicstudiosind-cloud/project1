import { errorMessage } from '../api'
import { setPinned } from '../featureActions'
import type { Conversation, Message } from '../types'
import { toast } from '../ui'
import { dispatchOpenThread } from './chat/MessageMenu'
import { FIcon } from './featureIcons'
import './features.css'
import './chat/message.css'

/** "Pinned", "Forwarded" and "Starred" labels shown above a message bubble. */
export function MessageTags({ msg }: { msg: Message }) {
  if (!msg.pinned && !msg.forwarded && !msg.starred) return null
  return (
    <div className="msg-tags">
      {msg.pinned && (
        <span className="tag pinned-tag" data-testid="pinned-label">
          <FIcon name="pin" size={11} /> Pinned
        </span>
      )}
      {msg.forwarded && (
        <span className="tag fwd-tag" data-testid="forwarded-label">
          Forwarded
        </span>
      )}
      {msg.starred && (
        <span className="tag star-tag" data-testid="starred-label" title="Starred" aria-label="Starred">
          <StarIcon /> Starred
        </span>
      )}
    </div>
  )
}

/** "N replies" link under a message that has a thread. Opens the thread view (PANELS listens). */
export function RepliesLink({ conversationId, msg }: { conversationId: number; msg: Message }) {
  const count = msg.replyCount ?? 0
  if (count <= 0) return null
  return (
    <button
      type="button"
      className="msg-replies"
      data-testid="message-replies"
      onClick={() => dispatchOpenThread(conversationId, msg.id)}
    >
      {count} {count === 1 ? 'reply' : 'replies'}
    </button>
  )
}

/** Pins or unpins. Pinning is limited to owners and admins in groups; either participant in a DM. */
export function canPinIn(conv: Conversation): boolean {
  return conv.type === 'dm' || conv.myRole === 'owner' || conv.myRole === 'admin'
}

export async function togglePin(conv: Conversation, msg: Message): Promise<void> {
  try {
    await setPinned(conv.id, msg.id, !msg.pinned)
  } catch (err) {
    toast.error(errorMessage(err))
  }
}

export function StarIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z" />
    </svg>
  )
}
