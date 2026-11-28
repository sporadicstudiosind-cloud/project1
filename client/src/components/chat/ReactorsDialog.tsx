import { memberName } from '../../conv'
import { EmojiGlyph } from '../../customEmoji'
import type { Conversation, Me, Message } from '../../types'
import { Avatar } from '../Avatar'
import { Modal } from '../Modal'
import { UserLink } from '../UserLink'
import '../../receipts.css'

/** "Who reacted" (message menu): every reaction with the people behind it. Each person opens their profile card. */
export function ReactorsDialog({ msg, conv, me, onClose }: { msg: Message; conv: Conversation; me: Me; onClose: () => void }) {
  const person = (id: number) => conv.members.find((m) => m.id === id)
  return (
    <Modal title="Reactions" onClose={onClose}>
      <div data-testid="reactors-dialog">
        {msg.reactions.length === 0 && <div className="receipt-empty">No reactions yet.</div>}
        {msg.reactions.map((r) => (
          <div className="receipt-section" key={r.emoji}>
            <div className="receipt-section-title">
              <EmojiGlyph emoji={r.emoji} /> {r.count}
            </div>
            {r.userIds.map((id) => {
              const m = person(id)
              if (!m) {
                return (
                  <div className="receipt-row" key={id} data-testid="reactor-row">
                    <span className="receipt-name">Someone who left</span>
                  </div>
                )
              }
              const name = id === me.id ? `${memberName(m)} (you)` : memberName(m)
              return (
                <div className="receipt-row" key={id} data-testid="reactor-row">
                  <UserLink userId={id} name={m.displayName} variant="avatar">
                    <Avatar name={m.displayName} color={m.avatarColor} url={m.avatarUrl} size={24} />
                  </UserLink>
                  <UserLink userId={id} name={m.displayName} className="receipt-name" testid="reactor-name">
                    {name}
                  </UserLink>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </Modal>
  )
}
