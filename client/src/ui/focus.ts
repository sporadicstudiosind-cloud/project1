import { useEffect, type RefObject } from 'react'

const FOCUSABLE = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[contenteditable="true"]',
  '[tabindex]',
].join(',')

/** Visible, enabled, tabbable descendants of root, in DOM order. */
export function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.closest('[inert], [hidden], [aria-hidden="true"]') &&
      el.getClientRects().length > 0,
  )
}

// Stack of active focus-trap roots. Only the top one traps focus.
const traps: HTMLElement[] = []

function topTrap(): HTMLElement | undefined {
  return traps[traps.length - 1]
}

function isInOverlay(node: Node | null): boolean {
  return node instanceof Element && node.closest('[data-ui-overlay]') !== null
}

function onKeyDown(e: KeyboardEvent) {
  const root = topTrap()
  if (!root || e.key !== 'Tab') return
  const cur = document.activeElement
  // A menu or other overlay that is open above the trap handles its own keys.
  if (cur && !root.contains(cur) && isInOverlay(cur)) return
  const items = getFocusable(root)
  if (items.length === 0) {
    e.preventDefault()
    root.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey) {
    if (!cur || cur === first || cur === root || !root.contains(cur)) {
      e.preventDefault()
      last.focus()
    }
  } else if (!cur || cur === last || !root.contains(cur)) {
    e.preventDefault()
    first.focus()
  }
}

function onFocusIn(e: FocusEvent) {
  const root = topTrap()
  const target = e.target
  if (!root || !(target instanceof Node)) return
  if (root.contains(target) || isInOverlay(target)) return
  // Focus escaped (e.g. a click on something outside): bring it back inside.
  const items = getFocusable(root)
  ;(items[0] ?? root).focus({ preventScroll: true })
}

let installed = false
function install() {
  if (installed || typeof document === 'undefined') return
  installed = true
  document.addEventListener('keydown', onKeyDown)
  document.addEventListener('focusin', onFocusIn)
}

/**
 * Moves focus into `ref` when `active` becomes true (to [data-autofocus], else the first focusable,
 * else the container itself; focus that is already inside is left alone), keeps Tab and Shift+Tab
 * inside it, and restores focus to the element that was focused before when it deactivates.
 * The container should have tabIndex={-1}.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const root = ref.current
    if (!active || !root) return
    install()
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null

    if (!root.contains(document.activeElement)) {
      const target =
        root.querySelector<HTMLElement>('[data-autofocus]') ?? getFocusable(root)[0] ?? root
      target.focus({ preventScroll: true })
    }

    traps.push(root)
    return () => {
      const index = traps.lastIndexOf(root)
      if (index >= 0) traps.splice(index, 1)
      if (previous && previous.isConnected && previous !== document.body) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [ref, active])
}

/**
 * Remembers the focused element while `active` and restores it on deactivation or unmount,
 * but only if focus is still inside `ref` or was lost to the body (so an action that moved focus
 * elsewhere, such as opening a dialog, is not overridden).
 */
export function useFocusReturn(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return () => {
      const node = ref.current
      const cur = document.activeElement
      const lost = !cur || cur === document.body || (node !== null && node.contains(cur))
      if (lost && previous && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [ref, active])
}
