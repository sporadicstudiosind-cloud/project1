import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export type Anchor = HTMLElement | { x: number; y: number }

export interface MenuItemDef {
  id: string
  label: ReactNode
  icon?: ReactNode
  testid?: string
  danger?: boolean
  disabled?: boolean
  hidden?: boolean
  checked?: boolean
  hint?: string
  /** Keep the menu open after selecting (view switches). */
  keepOpen?: boolean
  separator?: boolean
  onSelect?: () => void
}

/**
 * A menu in a portal, positioned from an anchor element or a point (right click). Uses the ds menu look
 * (ds-popover / ds-menu-item), but can carry data-testids, and is never clipped by a scrolling list.
 */
export function FloatMenu({ anchor, onClose, label, items, children, header }: { anchor: Anchor; onClose: () => void; label: string; items?: MenuItemDef[]; children?: ReactNode; header?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', top: 0, left: 0, visibility: 'hidden' })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const vw = window.innerWidth
    const vh = window.innerHeight
    const h = Math.min(el.scrollHeight, vh - 16) // a menu taller than the window scrolls inside itself
    let x: number
    let y: number
    if (anchor instanceof HTMLElement) {
      const r = anchor.getBoundingClientRect()
      x = r.right - w
      y = r.bottom + 8
      if (y + h > vh - 8) y = r.top - h - 8 >= 8 ? r.top - h - 8 : Math.max(8, vh - h - 8)
    } else {
      x = anchor.x
      y = anchor.y
      if (y + h > vh - 8) y = Math.max(8, vh - h - 8)
    }
    x = Math.max(8, Math.min(x, vw - w - 8))
    setStyle({ position: 'fixed', top: y, left: x, maxHeight: vh - 16, overflowY: 'auto' })
  }, [anchor, items?.length])

  useLayoutEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (ref.current?.contains(t)) return
      if (anchor instanceof HTMLElement && anchor.contains(t)) return // the trigger toggles it
      onClose()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus()
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [anchor, onClose])

  const onKey = (e: React.KeyboardEvent) => {
    const els = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])
    const i = els.indexOf(document.activeElement as HTMLElement)
    let n = -1
    if (e.key === 'ArrowDown') n = (i + 1) % els.length
    else if (e.key === 'ArrowUp') n = (i - 1 + els.length) % els.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = els.length - 1
    if (n < 0) return
    e.preventDefault()
    els[n]?.focus()
  }

  return createPortal(
    <div ref={ref} className="ds-root nx-floatmenu ds-popover ds-glass" style={style} role="menu" aria-label={label} onKeyDown={onKey}>
      {header}
      {items && (
        <div className="ds-menu">
          {items.filter((it) => !it.hidden).map((it) =>
            it.separator ? (
              <div key={it.id} className="ds-menu-sep" role="separator" />
            ) : (
              <button
                key={it.id}
                type="button"
                role={it.checked !== undefined ? 'menuitemradio' : 'menuitem'}
                aria-checked={it.checked}
                disabled={it.disabled}
                data-testid={it.testid}
                className={`ds-menu-item nx-menu-item${it.danger ? ' ds-menu-item--danger' : ''}`}
                onClick={() => { if (!it.keepOpen) onClose(); it.onSelect?.() }}
              >
                {it.icon && <span className="nx-menu-icon" aria-hidden="true">{it.icon}</span>}
                <span className="nx-menu-label">{it.label}</span>
                {it.hint && <span className="nx-menu-hint">{it.hint}</span>}
                {it.checked && <span className="nx-menu-check" aria-hidden="true">✓</span>}
              </button>
            ),
          )}
        </div>
      )}
      {children}
    </div>,
    document.body,
  )
}
