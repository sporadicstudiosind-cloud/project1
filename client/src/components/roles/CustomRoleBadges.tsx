import type { CSSProperties } from 'react'
import type { CustomRoleBadge } from '../../types'
import { Tooltip } from '../../ui'
import './custom-roles.css'

const HEX = /^#[0-9a-f]{6}$/i
/** Only #rrggbb reaches CSS (the server validates too). */
export const safeColor = (c: string | null | undefined): string | null => (c && HEX.test(c) ? c : null)

/**
 * Style for a display name coloured by a custom role (the highest role with the custom_name_color perk). The colour is
 * mixed with the theme's text colour in CSS (`.cr-name`), so it stays readable on light, dark and themed surfaces.
 */
export function nameColorProps(user: { nameColor?: string | null } | null | undefined): { className?: string; style?: CSSProperties } {
  const color = safeColor(user?.nameColor)
  if (!color) return {}
  return { className: 'cr-name', style: { '--cr-name': color } as CSSProperties }
}

interface Props {
  roles: CustomRoleBadge[] | null | undefined
  /** Show at most this many (highest first); the rest collapse into "+N". */
  max?: number
  /** `chip` shows the role name next to the symbol (profile cards, admin). */
  variant?: 'badge' | 'chip'
  className?: string
}

/** Small custom-role badges: the role symbol in the role colour, with the role name as tooltip and accessible name. */
export function CustomRoleBadges({ roles, max, variant = 'badge', className }: Props) {
  if (!roles?.length) return null
  const shown = max ? roles.slice(0, max) : roles
  const extra = roles.length - shown.length
  return (
    <span className={`crb-list${className ? ` ${className}` : ''}`} data-testid="custom-role-badges">
      {shown.map((r) => (
        <RoleBadgeItem key={r.id} role={r} variant={variant} />
      ))}
      {extra > 0 && (
        <Tooltip label={roles.slice(shown.length).map((r) => r.name).join(', ')}>
          <span className="crb crb-more" role="img" aria-label={`${extra} more role${extra === 1 ? '' : 's'}`}>
            +{extra}
          </span>
        </Tooltip>
      )}
    </span>
  )
}

export function RoleBadgeItem({ role, variant = 'badge' }: { role: CustomRoleBadge; variant?: 'badge' | 'chip' }) {
  const style = { '--rc': safeColor(role.color) ?? '#8a8a8a' } as CSSProperties
  if (variant === 'chip') {
    return (
      <span className="crb crb-chip" style={style} data-testid="custom-role-badge" data-role-id={role.id}>
        <span className="crb-sym" aria-hidden="true">{role.symbol}</span>
        <span className="crb-name">{role.name}</span>
      </span>
    )
  }
  return (
    <Tooltip label={role.name}>
      <span className="crb" role="img" aria-label={role.name} style={style} data-testid="custom-role-badge" data-role-id={role.id}>
        {role.symbol}
      </span>
    </Tooltip>
  )
}
