import type { Member } from '../types'
import { Avatar } from './Avatar'
import { UserLink } from './UserLink'

const MAX_SHOWN = 5

/** Compact "seen by" avatar stack shown under my last message; up to 5 avatars then "+n". */
export function SeenByStack({ members }: { members: Member[] }) {
  if (members.length === 0) return null
  const shown = members.slice(0, MAX_SHOWN)
  const extra = members.length - shown.length
  const names = members.map((m) => m.displayName).join(', ')
  return (
    <div className="seen-by" data-testid="seen-by" role="group" aria-label={`Seen by ${names}`} title={`Seen by ${names}`}>
      <span className="seen-stack">
        {shown.map((m) => (
          <UserLink key={m.id} userId={m.id} name={m.displayName} variant="avatar" className="seen-avatar" testid="seen-by-avatar" title={m.displayName}>
            <Avatar name={m.displayName} color={m.avatarColor} url={m.avatarUrl} size={16} />
          </UserLink>
        ))}
      </span>
      {extra > 0 && <span className="seen-more">+{extra}</span>}
    </div>
  )
}
