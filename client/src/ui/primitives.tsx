import type { ReactNode } from 'react'
import { Icon, isIconName, type IconName } from '../components/Icon'

/** Loading placeholder block. Static under prefers-reduced-motion. */
export function Skeleton({
  w = '100%',
  h = 14,
  radius = 'var(--radius-md, 8px)',
  className,
}: {
  w?: number | string
  h?: number | string
  radius?: number | string
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={className ? `ui-skeleton ${className}` : 'ui-skeleton'}
      style={{ width: w, height: h, borderRadius: radius }}
    />
  )
}

/** Keyboard key label, such as <Kbd>Ctrl</Kbd>. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ui-kbd">{children}</kbd>
}

/** Empty-state block. `icon` is an icon name or any node (for example an emoji). */
export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon?: IconName | ReactNode
  title: ReactNode
  body?: ReactNode
  action?: ReactNode
}) {
  let iconNode: ReactNode = null
  if (typeof icon === 'string' && isIconName(icon)) iconNode = <Icon name={icon} size={22} />
  else if (icon !== undefined && icon !== null && icon !== false) iconNode = icon
  return (
    <div className="ui-empty">
      {iconNode !== null && (
        <div className="ui-empty-icon" aria-hidden="true">
          {iconNode}
        </div>
      )}
      <div className="ui-empty-title">{title}</div>
      {body !== undefined && body !== null && body !== false && <div className="ui-empty-body">{body}</div>}
      {action !== undefined && action !== null && action !== false && <div className="ui-empty-action">{action}</div>}
    </div>
  )
}

/** Loading indicator. Announced as status with the label as its text. */
export function Spinner({ size = 24, label = 'Loading' }: { size?: number; label?: string }) {
  return (
    <span
      className="ui-spinner"
      role="status"
      style={{ width: size, height: size, borderWidth: Math.max(2, Math.round(size / 8)) }}
    >
      <span className="ui-visually-hidden">{label}</span>
    </span>
  )
}
