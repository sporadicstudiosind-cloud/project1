import { Avatar } from './Avatar'
import { UserLink } from './UserLink'
import { recipients } from '../receipts'
import type { Conversation, Me, Member, Message } from '../types'

interface ReadByPopoverProps {
  msg: Message
  conv: Conversation
  me: Me
  /** False when my read receipts are off: I can't see who read the message, so that list is hidden. */
  showRead: boolean
  onClose: () => void
}

function MemberSection({ title, users }: { title: string; users: Member[] }) {
  if (users.length === 0) return null
  return (
    <div className="receipt-section">
      <div className="receipt-section-title">{title}</div>
      {users.map((m) => (
        <div className="receipt-row" key={m.id} data-testid="read-by-row">
          <UserLink userId={m.id} name={m.displayName} variant="avatar">
            <Avatar name={m.displayName} color={m.avatarColor} url={m.avatarUrl} size={24} />
          </UserLink>
          <UserLink userId={m.id} name={m.displayName} className="receipt-name" testid="read-by-name">
            {m.displayName}
          </UserLink>
        </div>
      ))}
    </div>
  )
}

/** Group message info: who has read, who has it delivered, and who is still waiting. */
export function ReadByPopover({ msg, conv, me, showRead, onClose }: ReadByPopoverProps) {
  const others = recipients(conv, me.id)
  const read = showRead ? others.filter((m) => m.lastReadMessageId >= msg.id) : []
  const readIds = new Set(read.map((m) => m.id))
  const delivered = others.filter((m) => !readIds.has(m.id) && m.lastDeliveredMessageId >= msg.id)
  const deliveredIds = new Set(delivered.map((m) => m.id))
  const waiting = others.filter((m) => !readIds.has(m.id) && !deliveredIds.has(m.id))

  return (
    <div className="receipt-popover" role="dialog" aria-label="Message info" data-testid="read-by-popover">
      <button type="button" className="receipt-close" aria-label="Close" onClick={onClose}>
        ×
      </button>
      {showRead && <MemberSection title="Read by" users={read} />}
      <MemberSection title="Delivered to" users={delivered} />
      <MemberSection title="Waiting" users={waiting} />
      {others.length === 0 && <div className="receipt-empty">No one else is in this chat.</div>}
    </div>
  )
}
