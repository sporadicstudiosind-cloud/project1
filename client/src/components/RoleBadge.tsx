// ---- v4:CLIENT-ADMIN ----
import type { ReactNode } from 'react'
import type { UserRole } from '../types'
import { Tooltip } from '../ui'

type StaffRole = Exclude<UserRole, 'user'>

const BADGES: Record<StaffRole, { label: string; tip: string; icon: ReactNode }> = {
  owner: {
    label: 'Owner',
    tip: 'Owner: runs the server account, roles and safety settings. Only one owner exists.',
    icon: (
      <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8z" />
    ),
  },
  admin: {
    label: 'Admin',
    tip: 'Admin: runs the admin console within the permissions the owner has given.',
    icon: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  },
  mod: {
    label: 'Mod',
    tip: 'Moderator: reviews flags and hides or deletes messages, within the permissions given.',
    icon: (
      <>
        <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" />
        <path d="m9 12 2 2 4-4" />
      </>
    ),
  },
  trial: {
    label: 'Trial mod',
    tip: 'Trial moderator: on probation. The owner and admins decide whether they become a mod.',
    icon: (
      <>
        <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" strokeDasharray="3 2.5" />
        <path d="M12 8v4l2.5 1.5" />
      </>
    ),
  },
}

/** Compact role marker for names: Owner (crown), Admin (shield), Mod (badge). Renders nothing for regular users. */
export function RoleBadge({ role, className }: { role: UserRole | null | undefined; className?: string }) {
  if (!role || role === 'user' || !(role in BADGES)) return null
  const badge = BADGES[role as StaffRole]
  return (
    <Tooltip label={badge.tip}>
      <span className={`role-badge role-${role}${className ? ` ${className}` : ''}`} data-testid="role-badge" data-role={role}>
        <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          {badge.icon}
        </svg>
        {badge.label}
      </span>
    </Tooltip>
  )
}
// ---- end v4:CLIENT-ADMIN ----
