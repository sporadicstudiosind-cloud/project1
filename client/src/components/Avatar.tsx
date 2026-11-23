import { initials, presenceLabel, presenceState } from '../conv'
import type { UserStatus } from '../types'

interface AvatarProps {
  name: string
  color: string
  url?: string | null
  size?: number
}

export function Avatar({ name, color, url, size = 40 }: AvatarProps) {
  return (
    <div
      className="avatar"
      style={{ width: size, height: size, background: color, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
    >
      {url ? <img src={url} alt="" /> : initials(name)}
    </div>
  )
}

interface PresenceDotProps {
  user: { online: boolean; status: UserStatus; lastSeen: number | null }
}

export function PresenceDot({ user }: PresenceDotProps) {
  const state = presenceState(user)
  return (
    <span
      className={`presence-dot ${state}`}
      data-testid="presence-dot"
      data-status={state}
      title={presenceLabel(user)}
    />
  )
}
