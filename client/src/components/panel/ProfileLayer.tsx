import { useEffect, useState, type ComponentType } from 'react'
import { PROFILE_EVENT, type ProfileDetail } from './panelEvents'

interface CardProps { userId: number; anchor: { x: number; y: number }; onClose: () => void }

/** The one profile popover layer: every UserLink anywhere in the app opens its card here. */
export function ProfileLayer({ card: ProfileCard }: { card: ComponentType<CardProps> }) {
  const [target, setTarget] = useState<ProfileDetail | null>(null)

  useEffect(() => {
    const onProfile = (e: CustomEvent<ProfileDetail>) => setTarget(e.detail)
    window.addEventListener(PROFILE_EVENT, onProfile)
    return () => window.removeEventListener(PROFILE_EVENT, onProfile)
  }, [])

  if (!target) return null
  return (
    <ProfileCard
      key={`${target.userId}-${target.x}-${target.y}`}
      userId={target.userId}
      anchor={{ x: target.x, y: target.y }}
      onClose={() => setTarget(null)}
    />
  )
}
