import { isPhone, useBackLayer } from '../backstack'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode, type KeyboardEvent } from 'react'
import { Portal, cx, useDismiss, useFocusTrap, useScrollLock } from './util'
import { Button, IconButton } from './controls'
import { Icon } from './icons'
import { ResizeEdge, useWidth } from './resize'

/* ---------------- Popover ---------------- */
export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'
export interface PopoverProps {
  /** Render the trigger. Spread `props` on the button. */
  trigger: (props: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': 'dialog' | 'menu' }, open: boolean) => ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  placement?: PopoverPlacement
  role?: 'dialog' | 'menu'
  className?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
}
export function Popover({ trigger, children, placement = 'bottom-start', role = 'dialog', className, open: openProp, onOpenChange }: PopoverProps) {
  const [inner, setInner] = useState(false)
  const open = openProp ?? inner
  const set = useCallback((v: boolean) => { setInner(v); onOpenChange?.(v) }, [onOpenChange])
  const wrap = useRef<HTMLDivElement>(null)
  useDismiss(wrap, open, () => set(false))
  useBackLayer(open, () => set(false))
  const close = () => set(false)
  return (
    <div className="ds-popover-wrap" ref={wrap}>
      {trigger({ onClick: () => set(!open), 'aria-expanded': open, 'aria-haspopup': role }, open)}
      {open && (
        <div className={cx('ds-popover ds-glass', `ds-popover--${placement}`, className)} role={role}>
          <span className={cx('ds-tail', placement.startsWith('top') ? 'ds-tail--down' : 'ds-tail--up', placement.endsWith('end') && 'ds-tail--right')} style={{ ['--tail-x' as string]: '26px' }} aria-hidden="true"><i /></span>
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </div>
  )
}

/* ---------------- Menu ---------------- */
export type MenuEntry =
  | { type?: 'item'; id: string; label: ReactNode; icon?: ReactNode; danger?: boolean; disabled?: boolean; onSelect: () => void }
  | { type: 'separator'; id: string }
export interface MenuProps {
  trigger: PopoverProps['trigger']
  items: MenuEntry[]
  placement?: PopoverPlacement
}
export function Menu({ trigger, items, placement }: MenuProps) {
  return (
    <Popover trigger={trigger} placement={placement} role="menu">
      {close => <MenuList items={items} close={close} />}
    </Popover>
  )
}
function MenuList({ items, close }: { items: MenuEntry[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus() }, [])
  const onKey = (e: KeyboardEvent) => {
    const els = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])
    const i = els.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); els[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); els[els.length - 1]?.focus() }
  }
  return (
    <div className="ds-menu" ref={ref} onKeyDown={onKey}>
      {items.map(it => it.type === 'separator'
        ? <div key={it.id} className="ds-menu-sep" role="separator" />
        : (
          <button key={it.id} type="button" role="menuitem" disabled={it.disabled}
            className={cx('ds-menu-item', it.danger && 'ds-menu-item--danger')}
            onClick={() => { close(); it.onSelect() }}>
            {it.icon}{it.label}
          </button>
        ))}
    </div>
  )
}

/* ---------------- Dialog ---------------- */
export interface DialogProps {
  open: boolean
  onClose: () => void
  title: string
  children?: ReactNode
  actions?: ReactNode
  /** Clicking the scrim closes (default true). */
  dismissible?: boolean
}
export function Dialog({ open, onClose, title, children, actions, dismissible = true }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null)
  const tid = useId()
  useScrollLock(open)
  useFocusTrap(ref, open)
  useBackLayer(open, () => { if (dismissible) onClose() })
  useEffect(() => {
    if (!open) return
    const k = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && dismissible) onClose() }
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [open, onClose, dismissible])
  if (!open) return null
  return (
    <Portal>
      <div className="ds-overlay ds-root" onPointerDown={e => { if (dismissible && e.target === e.currentTarget) onClose() }}>
        <div ref={ref} className="ds-dialog ds-glass" role="dialog" aria-modal="true" aria-labelledby={tid} tabIndex={-1}>
          <span className="ds-tail ds-tail--down" aria-hidden="true"><i /></span>
          <h2 className="ds-dialog-title" id={tid}>{title}</h2>
          {children && <div className="ds-dialog-body">{children}</div>}
          {actions && <div className="ds-dialog-actions">{actions}</div>}
        </div>
      </div>
    </Portal>
  )
}

/* ---------------- Sheet ---------------- */
export interface SheetProps {
  open: boolean
  onClose: () => void
  title: string
  side?: 'right' | 'left' | 'bottom'
  /** Default width in px of a side sheet. Sheets with the same `sizeKey` share the width people dragged them to. */
  width?: number
  sizeKey?: string
  /** Changes whenever something asks for this sheet again: a sheet that was tucked away comes back. */
  nudge?: unknown
  children?: ReactNode
}
const sheetMax = () => window.innerWidth - 40
export function Sheet({ open, onClose, title, side = 'right', width: base = 560, sizeKey = 'panel', nudge, children }: SheetProps) {
  const [dragged, setWidth] = useWidth(`sc-width-${sizeKey}`, 360, sheetMax)
  const width = dragged ?? base
  const wide = width > base + 60
  const ref = useRef<HTMLDivElement>(null)
  const tid = useId()
  // Tucked away: only a thin handle is left at the edge of the window and the app behind it works as usual.
  const [tuckedAway, setTucked] = useState(false)
  useEffect(() => { setTucked(false) }, [open, nudge])
  const tucked = tuckedAway && side !== 'bottom'
  const shown = open && !tucked
  useScrollLock(shown)
  useFocusTrap(ref, shown)
  useBackLayer(shown, onClose)
  useEffect(() => {
    if (!shown) return
    const k = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [shown, onClose])
  if (!open) return null
  return (
    <Portal>
      <div data-tucked={tucked ? '' : undefined} className={cx('ds-overlay ds-overlay--sheet ds-root', `ds-overlay--sheet-${side}`)}
        onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
        <div ref={ref} className={cx('ds-sheet ds-glass', `ds-sheet--${side}`)} role="dialog" aria-modal={shown} aria-labelledby={tid} inert={tucked} tabIndex={-1} style={side === 'bottom' ? undefined : { ['--sheet-w' as string]: `${width}px` }}>
          {side === 'bottom' && <div className="ds-sheet-grab" aria-hidden="true" />}
          <div className="ds-sheet-head">
            <h2 className="ds-dialog-title" id={tid} style={{ margin: 0 }}>{title}</h2>
            <div className="ds-sheet-tools">
              {side !== 'bottom' && <IconButton label={wide ? 'Make smaller' : 'Make bigger'} size="sm" className="ds-sheet-grow" data-testid="sheet-grow" onClick={() => setWidth(wide ? null : Math.max(base + 100, window.innerWidth * 0.72))}><Icon name={wide ? 'shrink' : 'expand'} size={18} /></IconButton>}
              {/* Phones: a side sheet is a whole page, so it closes with a back arrow on the left. */}
              <IconButton label="Close" size="sm" className="ds-sheet-close" onClick={onClose}><Icon name={side !== 'bottom' && isPhone() ? 'chevron-left' : 'close'} size={side !== 'bottom' && isPhone() ? 24 : 18} /></IconButton>
            </div>
          </div>
          {children}
        </div>
        {side !== 'bottom' && <div className="ds-sheet-edge" data-side={side} style={{ ['--sheet-w' as string]: `${width}px` }}><ResizeEdge edge={side === 'right' ? 'left' : 'right'} label={title} measure={() => ref.current?.offsetWidth ?? width} onWidth={setWidth} tucked={tucked} onToggle={() => setTucked((v) => !v)} /></div>}
      </div>
    </Portal>
  )
}

/* ---------------- Tooltip ---------------- */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const [show, setShow] = useState(false)
  const id = useId()
  return (
    <span className="ds-tooltip-wrap" onMouseEnter={() => setShow(true)} onMouseLeave={() => setShow(false)}
      onFocus={() => setShow(true)} onBlur={() => setShow(false)} aria-describedby={show ? id : undefined}
      onKeyDown={e => { if (e.key === 'Escape') setShow(false) }}>
      {children}
      {show && <span role="tooltip" id={id} className="ds-tooltip">{text}</span>}
    </span>
  )
}

/* ---------------- Toast ---------------- */
export type ToastTone = 'info' | 'success' | 'danger' | 'warn'
export interface ToastOptions { tone?: ToastTone; duration?: number }
interface ToastItem { id: number; message: ReactNode; tone: ToastTone }
const ToastCtx = createContext<((message: ReactNode, opts?: ToastOptions) => void) | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const next = useRef(1)
  const dismiss = useCallback((id: number) => setItems(l => l.filter(t => t.id !== id)), [])
  const push = useCallback((message: ReactNode, opts: ToastOptions = {}) => {
    const id = next.current++
    setItems(l => [...l.slice(-3), { id, message, tone: opts.tone ?? 'info' }])
    window.setTimeout(() => dismiss(id), opts.duration ?? 4000)
  }, [dismiss])
  const value = useMemo(() => push, [push])
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <Portal>
        <div className="ds-toasts ds-root" style={{ background: 'transparent' }} role="region" aria-label="Notifications" aria-live="polite">
          {items.map(t => (
            <div key={t.id} className={cx('ds-toast ds-glass', `ds-toast--${t.tone}`)} role={t.tone === 'danger' ? 'alert' : 'status'}>
              <span className="ds-toast-dot" aria-hidden="true" />
              <span className="ds-toast-msg">{t.message}</span>
              <Button variant="ghost" size="sm" onClick={() => dismiss(t.id)}>Dismiss</Button>
            </div>
          ))}
        </div>
      </Portal>
    </ToastCtx.Provider>
  )
}
export function useToast() {
  const ctx = useContext(ToastCtx)
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>')
  return ctx
}
