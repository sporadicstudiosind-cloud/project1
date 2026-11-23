import type { Member } from '../types'
import { Avatar } from './Avatar'

const MAX_SHOWN = 5

/** Compact "seen by" avatar stack shown under my last message; up to 5 avatars then "+n". */
export function SeenByStack({ members }: { members: Member[] }) {
  if (members.length === 0) return null
  const shown = members.slice(0, MAX_SHOWN)
  const extra = members.length - shown.length
  const names = members.map((m) => m.displayName).join(', ')
  return (
    <div className="seen-by" data-testid="seen-by" aria-label={`Seen by ${names}`} title={`Seen by ${names}`}>
      <span className="seen-stack">
        {shown.map((m) => (
          <span className="seen-avatar" key={m.id}>
            <Avatar name={m.displayName} color={m.avatarColor} url={m.avatarUrl} size={16} />
          </span>
        ))}
      </span>
      {extra > 0 && <span className="seen-more">+{extra}</span>}
    </div>
  )
}
