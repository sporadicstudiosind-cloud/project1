import { errorMessage } from '../api'
import { setPinned } from '../featureActions'
import type { Conversation, Message } from '../types'
import { toast } from '../ui'
import { openReplies } from './chat/RepliesSheet'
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

/** "N Replies" link under a message that has replies. Opens the replies sheet (RepliesSheetHost in ChatView). */
export function RepliesLink({ conversationId, msg }: { conversationId: number; msg: Message }) {
  const count = msg.replyCount ?? 0
  if (count <= 0) return null
  return (
    <button
      type="button"
      className="msg-replies"
      data-testid="message-replies"
      onClick={() => openReplies(conversationId, msg.id)}
    >
      {count} {count === 1 ? 'Reply' : 'Replies'}
    </button>
  )
}

/** Most names a reaction tooltip lists before "and N others". */
export const REACTOR_NAMES_MAX = 10

/** "You, Ana and Bo" / "You, Ana, ... and 3 others": who reacted, for a reaction chip's tooltip. */
export function reactorNames(userIds: number[], nameOf: (id: number) => string, max = REACTOR_NAMES_MAX): string {
  const names = userIds.slice(0, max).map(nameOf)
  const rest = userIds.length - names.length
  if (rest > 0) return `${names.join(', ')} and ${rest} ${rest === 1 ? 'other' : 'others'}`
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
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
