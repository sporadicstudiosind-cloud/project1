import { Children, cloneElement, createContext, isValidElement, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { cx } from './util'

/* ---------------- Goo filters (rendered with each user; ids are shared and identical) ---------------- */
function GooDefs() {
  return (
    <svg className="ds-goo-defs" aria-hidden="true" focusable="false">
      <defs>
        <filter id="ds-goo" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="b" />
          <feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8" />
        </filter>
        <filter id="ds-goo-soft" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.4" result="b" />
          <feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" />
        </filter>
      </defs>
    </svg>
  )
}

/* ---------------- Sparkles (visible only under data-motion="max") ---------------- */
const SPARKS = [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
  const a = (i / 8) * Math.PI * 2, r = i % 2 ? 24 : 34
  return { dx: `${Math.round(Math.cos(a) * r)}px`, dy: `${Math.round(Math.sin(a) * r)}px` }
})
/** Pass a changing `burst` number to fire a burst. Removes itself after the animation. */
export function Sparkles({ burst }: { burst: number }) {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (!burst) return
    setShown(burst)
    const t = window.setTimeout(() => setShown(0), 320)
    return () => window.clearTimeout(t)
  }, [burst])
  if (!shown) return null
  return (
    <span className="ds-sparkles" key={shown} aria-hidden="true">
      {SPARKS.map((s, i) => <span key={i} className="ds-spark" style={{ '--dx': s.dx, '--dy': s.dy } as CSSProperties} />)}
    </span>
  )
}

/* ---------------- Skeleton ---------------- */
export interface SkeletonProps { width?: number | string; height?: number | string; circle?: boolean; text?: boolean; className?: string }
export function Skeleton({ width, height, circle, text, className }: SkeletonProps) {
  const style: CSSProperties = { width, height }
  return <span className={cx('ds-skeleton', circle && 'ds-skeleton--circle', text && 'ds-skeleton--text', className)} style={style} aria-hidden="true" />
}

/* ---------------- Avatar (squircle) ---------------- */
export type AvatarStatus = 'online' | 'away' | 'dnd' | 'offline'
export interface AvatarProps { name: string; src?: string; size?: 'sm' | 'md' | 'lg' | 'xl'; status?: AvatarStatus; className?: string; /** user's avatar colour for the monogram */ color?: string; /** granted profile-picture effect */ effect?: string }
function hueOf(t: string): number { let h = 0; for (const c of t) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360 }
export function Avatar({ name, src, size = 'md', status, className, color, effect }: AvatarProps) {
  const [broken, setBroken] = useState(false)
  const initials = name.split(/\s+/).map(w => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean).slice(0, 2).map(w => [...w][0].toUpperCase()).join('') || [...name.trim()][0] || '?'
  const photo = !!src && !broken
  const h = hueOf(name)
  const a = color || `hsl(${h} 72% 58%)`
  const style = photo ? undefined : ({ '--av-a': a, '--av-b': color ? `color-mix(in srgb, ${color} 70%, #000)` : `hsl(${(h + 40) % 360} 70% 46%)` } as CSSProperties)
  return (
    <span className={cx('ds-avatar', size !== 'md' && `ds-avatar--${size}`, !photo && 'ds-avatar--mono', className)} style={style} data-fx={effect || undefined} role="img" aria-label={status ? `${name}, ${status}` : name}>
      {photo ? <img src={src} alt="" onError={() => setBroken(true)} /> : <span aria-hidden="true">{initials}</span>}
      {status && <span className={cx('ds-status', `ds-status--${status}`)} aria-hidden="true" />}
    </span>
  )
}

/* ---------------- Badge / Pill ---------------- */
export type BadgeKind = 'neutral' | 'unread' | 'mention' | 'soft' | 'success' | 'warn'
export interface BadgeProps { kind?: BadgeKind; children: ReactNode; max?: number; className?: string; label?: string; /** sparkle when this badge mounts (max only) */ sparkle?: boolean }
export function Badge({ kind = 'neutral', children, max = 99, className, label, sparkle }: BadgeProps) {
  const text = typeof children === 'number' && children > max ? `${max}+` : children
  const aria = label ?? (kind === 'mention' ? `${children} mentions` : kind === 'unread' ? `${children} unread` : undefined)
  return <span className={cx('ds-badge', kind !== 'neutral' && `ds-badge--${kind}`, sparkle && 'ds-badge--pop', className)} aria-label={aria}>{text}{sparkle && <Sparkles burst={1} />}</span>
}

/* ---------------- Bubble (+ gooey BubbleGroup) ---------------- */
interface GooCtxValue { layer: 'bg' | 'fg'; pressed: number | null; press: (i: number | null) => void }
const GooCtx = createContext<GooCtxValue | null>(null)

export interface BubbleProps { from: 'me' | 'them'; position?: 'single' | 'first' | 'middle' | 'last'; children: ReactNode; className?: string; /** set by BubbleGroup */ gooIndex?: number }
export function Bubble({ from, position = 'single', children, className, gooIndex = -1 }: BubbleProps) {
  const g = useContext(GooCtx)
  const [solo, setSolo] = useState(false)
  const pressed = g ? g.pressed === gooIndex : solo
  const down = () => { if (g) { if (g.layer === 'fg') g.press(gooIndex) } else setSolo(true) }
  const up = () => { if (g) g.press(null); else setSolo(false) }
  return (
    <div className={cx('ds-bubble-row', from === 'me' && 'ds-bubble-row--me')}>
      <div className={cx('ds-bubble', `ds-bubble--${from}`, position !== 'single' && `ds-bubble--${position}`, pressed && 'ds-bubble--pressed', className)}
        onPointerDown={down} onPointerUp={up} onPointerLeave={up} onPointerCancel={up}>{children}</div>
    </div>
  )
}

/** Consecutive bubbles that melt together. Backgrounds are drawn in a goo-filtered layer; text sits in a crisp layer above. */
export function BubbleGroup({ children }: { children: ReactNode }) {
  const [pressed, setPressed] = useState<number | null>(null)
  const kids = Children.toArray(children).map((c, i) => isValidElement(c) ? cloneElement(c as ReactElement<BubbleProps>, { gooIndex: i }) : c)
  return (
    <div className="ds-bubble-group">
      <GooDefs />
      <GooCtx.Provider value={{ layer: 'bg', pressed, press: setPressed }}>
        <div className="ds-bubble-layer ds-bubble-layer--bg" aria-hidden="true">{kids}</div>
      </GooCtx.Provider>
      <GooCtx.Provider value={{ layer: 'fg', pressed, press: setPressed }}>
        <div className="ds-bubble-layer ds-bubble-layer--fg">{kids}</div>
      </GooCtx.Provider>
    </div>
  )
}

/* ---------------- Dock ---------------- */
export interface DockItem { id: string; label: string; icon: ReactNode; badge?: ReactNode; onSelect: () => void }
export interface DockProps { items: DockItem[]; activeId?: string; 'aria-label'?: string; className?: string }
export function Dock({ items, activeId, className, ...rest }: DockProps) {
  const nav = useRef<HTMLElement>(null)
  const [x, setX] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = nav.current
    if (!el) return
    const measure = () => {
      const a = el.querySelector<HTMLElement>('[aria-current="true"]')
      setX(a ? a.offsetLeft + 24 : null)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [activeId, items.length])
  const dot = (b?: boolean): CSSProperties => ({ transform: `translateX(${x ?? 0}px)`, opacity: x === null ? 0 : 1, ...(b ? {} : {}) })
  return (
    <nav ref={nav} className={cx('ds-dock ds-glass', className)} aria-label={rest['aria-label'] ?? 'Tools'}>
      <GooDefs />
      <div className="ds-dock-goo" aria-hidden="true">
        <span className="ds-dock-dot" style={dot()} />
        <span className="ds-dock-dot ds-dock-dot--b" style={dot(true)} />
      </div>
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
