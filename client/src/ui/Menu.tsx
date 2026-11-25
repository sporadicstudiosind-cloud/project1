import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import { Icon, isIconName, type IconName } from '../components/Icon'
import { useMediaQuery } from './hooks'
import { useEscape } from './overlays'
import { Kbd } from './primitives'

export interface MenuItem {
  label?: string
  /** An icon name (see components/Icon.tsx) or any node. */
  icon?: IconName | ReactNode
  onSelect?: () => void
  danger?: boolean
  disabled?: boolean
  /** Display-only hint, such as "Ctrl+K". Hidden from screen readers. */
  shortcut?: string
  /** Renders a divider instead of an item. */
  separator?: boolean
  /** Leaves the item out entirely (handy for permission-gated entries). */
  hidden?: boolean
  /** Shows a check mark and sets aria-checked (the item becomes a menuitemradio). */
  checked?: boolean
  /** Rendered as data-testid on the item. */
  testid?: string
}

/** An element to open below, or a viewport point (for context menus). */
export type MenuAnchor = Element | { x: number; y: number }

export interface MenuProps {
  items: MenuItem[]
  anchor: MenuAnchor
  onClose: () => void
  /** Accessible name for the menu. */
  label?: string
  /** Optional content above the items (e.g. a quick-reaction row). */
  header?: ReactNode
}

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

const EDGE = 8
const GAP = 4

/** Places a box of `size` below the anchor, flipping above and clamping to the viewport. */
function placeMenu(rect: Box, size: { w: number; h: number }, vw: number, vh: number) {
  let top = rect.bottom + GAP
  if (top + size.h > vh - EDGE) {
    const above = rect.top - GAP - size.h
    top = above >= EDGE ? above : Math.max(EDGE, vh - EDGE - size.h)
  }
  let left = rect.left
  if (left + size.w > vw - EDGE) left = rect.right - size.w
  left = Math.min(Math.max(EDGE, left), Math.max(EDGE, vw - EDGE - size.w))
  return { left, top: Math.max(EDGE, top) }
}

function renderIcon(icon: IconName | ReactNode) {
  if (icon === undefined || icon === null || icon === false || icon === '') return null
  if (typeof icon === 'string' && isIconName(icon)) return <Icon name={icon} size={16} />
  return icon
}

const ITEM_SELECTOR = '[role^="menuitem"]:not([disabled])'

/** Phones and touch devices get a bottom sheet instead of a popover. */
export const SHEET_QUERY = '(hover: none), (max-width: 640px)'

/** Only one menu is open at a time: opening a new one closes the previous. */
let closeCurrent: (() => void) | null = null

/** Drops hidden items and tidies separators: none at the ends, never two in a row. */
function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = []
  for (const it of items) {
    if (it.hidden) continue
    if (it.separator && (out.length === 0 || out[out.length - 1].separator)) continue
    out.push(it)
  }
  while (out.length && out[out.length - 1].separator) out.pop()
  return out
}

/**
 * Action menu. Arrow keys, Home and End move between items; Enter or Space activates; typing letters
 * jumps to a matching item; Escape or Tab closes it. Focus returns to the previous element when it closes.
 * Closes on an outside click and on scroll or resize. On touch devices (hover: none) it renders as a
 * bottom sheet. Menus render in a portal, so they are not clipped by their container.
 */
export function Menu({ items: rawItems, anchor, onClose, label = 'Menu', header }: MenuProps) {
  const touch = useMediaQuery(SHEET_QUERY)
  const items = tidy(rawItems)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const typeahead = useRef({ text: '', at: 0 })

  // Remember what had focus when the menu rendered (before anything moves focus into it) and give
  // focus back to the trigger on close, unless the chosen action already moved it somewhere else.
  const [trigger] = useState<Element | null>(() => document.activeElement)
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  useEffect(() => {
    return () => {
      const cur = document.activeElement
      const lost = !cur || cur === document.body || menuRef.current?.contains(cur)
      if (!lost) return
      const a = anchorRef.current
      const target = a instanceof HTMLElement && a.isConnected ? a : trigger
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true })
    }
  }, [trigger])
  useEscape(onClose)

  // Opening a menu closes any other that is open.
  useEffect(() => {
    const mine = () => closeRef.current()
    if (closeCurrent && closeCurrent !== mine) closeCurrent()
    closeCurrent = mine
    return () => {
      if (closeCurrent === mine) closeCurrent = null
    }
  }, [])

  // Position below the anchor (or at the point), flipping to stay in the viewport.
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el || touch) return
    const rect: Box =
      anchor instanceof Element
        ? anchor.getBoundingClientRect()
        : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y }
    setPos(placeMenu(rect, { w: el.offsetWidth, h: el.offsetHeight }, window.innerWidth, window.innerHeight))
  }, [anchor, touch])

  // Focus the first item once the menu is open.
  useEffect(() => {
    const menu = menuRef.current
    const first = menu?.querySelector<HTMLElement>(ITEM_SELECTOR)
    ;(first ?? menu)?.focus({ preventScroll: true })
  }, [])

  // Outside pointer down closes. The anchor is ignored so its own click can toggle the menu.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (menuRef.current?.contains(target)) return
      // The sheet's scrim closes on click, so the tap does not fall through to what is underneath.
      if (target instanceof Element && target.classList.contains('ui-menu-scrim')) return
      if (anchor instanceof Element && anchor.contains(target)) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [anchor, onClose])

  // Scrolling or resizing the page would leave a fixed menu floating, so close it.
  useEffect(() => {
    if (touch) return // the sheet is pinned to the bottom and the scrim blocks scrolling
    const onMove = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return
      onClose()
    }
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [onClose, touch])

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current
    if (!menu) return
    const nodes = Array.from(menu.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR))
    if (nodes.length === 0) return
    const idx = nodes.indexOf(document.activeElement as HTMLButtonElement)
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        nodes[(idx + 1) % nodes.length].focus()
        return
      case 'ArrowUp':
        e.preventDefault()
        nodes[idx <= 0 ? nodes.length - 1 : idx - 1].focus()
        return
      case 'Home':
        e.preventDefault()
        nodes[0].focus()
        return
      case 'End':
        e.preventDefault()
        nodes[nodes.length - 1].focus()
        return
      case 'Tab':
        e.preventDefault()
        onClose()
        return
    }
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ta = typeahead.current
      const now = Date.now()
      ta.text = now - ta.at > 500 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase()
      ta.at = now
      // A single letter moves past the current item; a longer prefix may match the current item.
      const base = Math.max(idx, 0) + (ta.text.length > 1 ? 0 : 1)
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[(base + i) % nodes.length]
        if ((node.dataset.label ?? '').toLowerCase().startsWith(ta.text)) {
          e.preventDefault()
          node.focus()
          return
        }
      }
    }
  }

  const content = (
    <div
      ref={menuRef}
      className={`ui-menu${touch ? ' is-sheet' : ''}${touch || pos ? ' is-placed' : ''}`}
      role="menu"
      aria-label={label}
      aria-orientation="vertical"
      data-ui-overlay
      tabIndex={-1}
      style={touch ? undefined : { left: pos?.left ?? 0, top: pos?.top ?? 0 }}
      onKeyDown={onKeyDown}
    >
      {header}
      {items.map((item, i) =>
        item.separator ? (
          <div key={`sep-${i}`} className="ui-menu-sep" role="separator" />
        ) : (
          <button
            key={`${item.label ?? ''}-${i}`}
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            className={`ui-menu-item${item.danger ? ' is-danger' : ''}${item.checked ? ' is-checked' : ''}`}
            data-label={item.label ?? ''}
            data-testid={item.testid}
            disabled={item.disabled}
            onClick={() => {
              item.onSelect?.()
              onClose()
            }}
          >
            {renderIcon(item.icon)}
            <span className="ui-menu-label">{item.label}</span>
            {item.checked && <Icon name="check" size={16} />}
            {item.shortcut && (
              <span className="ui-menu-shortcut" aria-hidden="true">
                <Kbd>{item.shortcut}</Kbd>
              </span>
            )}
          </button>
        ),
      )}
    </div>
  )

  return createPortal(
    <>
      {touch && <div className="ui-menu-scrim" data-ui-overlay onClick={onClose} />}
      {content}
    </>,
    document.body,
  )
}

/**
 * Context-menu helper. Call open() from an onContextMenu handler (with the event) or with an element
 * to open below it, and render `menu` once in the component's JSX.
 *
 *   const ctx = useContextMenu()
 *   <div onContextMenu={(e) => ctx.open(e, items)}>...</div>
 *   {ctx.menu}
 */
export function useContextMenu() {
  const [state, setState] = useState<{ anchor: MenuAnchor; items: MenuItem[]; key: number } | null>(null)

  const open = useCallback((source: Element | MouseEvent | ReactMouseEvent<Element>, items: MenuItem[]) => {
    let anchor: MenuAnchor
    if (source instanceof Element) {
      anchor = source
    } else {
      const native: MouseEvent = 'nativeEvent' in source ? source.nativeEvent : source
      native.preventDefault()
      source.stopPropagation()
      anchor = { x: native.clientX, y: native.clientY }
    }
    setState((prev) => ({ anchor, items, key: (prev?.key ?? 0) + 1 }))
  }, [])

  const close = useCallback(() => setState(null), [])

  const menu = state ? (
    <Menu key={state.key} items={state.items} anchor={state.anchor} onClose={close} label="Context menu" />
  ) : null

  return { open, close, menu, isOpen: state !== null }
}
