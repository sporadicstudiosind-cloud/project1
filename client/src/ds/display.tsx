import { useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from './util'

/* ---------------- Skeleton ---------------- */
export interface SkeletonProps { width?: number | string; height?: number | string; circle?: boolean; text?: boolean; className?: string }
export function Skeleton({ width, height, circle, text, className }: SkeletonProps) {
  const style: CSSProperties = { width, height }
  return <span className={cx('ds-skeleton', circle && 'ds-skeleton--circle', text && 'ds-skeleton--text', className)} style={style} aria-hidden="true" />
}

/* ---------------- Avatar ---------------- */
export type AvatarStatus = 'online' | 'away' | 'dnd' | 'offline'
export interface AvatarProps { name: string; src?: string; size?: 'sm' | 'md' | 'lg' | 'xl'; status?: AvatarStatus; className?: string }
export function Avatar({ name, src, size = 'md', status, className }: AvatarProps) {
  const [broken, setBroken] = useState(false)
  const initials = name.trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() ?? '').join('') || '?'
  return (
    <span className={cx('ds-avatar', size !== 'md' && `ds-avatar--${size}`, className)} role="img" aria-label={status ? `${name}, ${status}` : name}>
      {src && !broken ? <img src={src} alt="" onError={() => setBroken(true)} /> : <span aria-hidden="true">{initials}</span>}
      {status && <span className={cx('ds-status', `ds-status--${status}`)} aria-hidden="true" />}
    </span>
  )
}

/* ---------------- Badge / Pill ---------------- */
export type BadgeKind = 'neutral' | 'unread' | 'mention' | 'soft' | 'success' | 'warn'
export interface BadgeProps { kind?: BadgeKind; children: ReactNode; max?: number; className?: string; label?: string }
export function Badge({ kind = 'neutral', children, max = 99, className, label }: BadgeProps) {
  const text = typeof children === 'number' && children > max ? `${max}+` : children
  const aria = label ?? (kind === 'mention' ? `${children} mentions` : kind === 'unread' ? `${children} unread` : undefined)
  return <span className={cx('ds-badge', kind !== 'neutral' && `ds-badge--${kind}`, className)} aria-label={aria}>{text}</span>
}

/* ---------------- Bubble ---------------- */
export interface BubbleProps { from: 'me' | 'them'; position?: 'single' | 'first' | 'middle' | 'last'; children: ReactNode; className?: string }
export function Bubble({ from, position = 'single', children, className }: BubbleProps) {
  return (
    <div className={cx('ds-bubble-row', from === 'me' && 'ds-bubble-row--me')}>
      <div className={cx('ds-bubble', `ds-bubble--${from}`, position !== 'single' && `ds-bubble--${position}`, className)}>{children}</div>
    </div>
  )
}

/* ---------------- Dock ---------------- */
export interface DockItem { id: string; label: string; icon: ReactNode; badge?: ReactNode; onSelect: () => void }
export interface DockProps { items: DockItem[]; activeId?: string; 'aria-label'?: string; className?: string }
export function Dock({ items, activeId, className, ...rest }: DockProps) {
  return (
    <nav className={cx('ds-dock ds-glass', className)} aria-label={rest['aria-label'] ?? 'Tools'}>
      {items.map(it => (
        <button key={it.id} type="button" className="ds-dock-item" aria-current={it.id === activeId ? 'true' : undefined} onClick={it.onSelect}>
          <span className="ds-dock-icon" aria-hidden="true">{it.icon}</span>
          <span className="ds-dock-label">{it.label}</span>
          {it.badge !== undefined && <span className="ds-dock-badge">{it.badge}</span>}
        </button>
      ))}
    </nav>
  )
}
