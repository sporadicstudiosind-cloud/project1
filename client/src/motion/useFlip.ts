import { useLayoutEffect, useRef, type RefObject } from 'react'
import { effectiveReduceMotion } from '../components/settings/appearance'

interface Pos {
  x: number
  y: number
}

/**
 * FLIP reordering for a list. Positions are measured on every commit, relative to the container's scroll
 * content, so scrolling alone never counts as a move. When `orderKey` changes, each child that moved since
 * the previous commit animates from its old spot to its new one with a transform (GPU-friendly, no layout
 * work during the animation). Under reduced motion it only keeps the measurements.
 *
 * @param ref       the container that holds the items
 * @param selector  which descendants are items, e.g. '.conv-li'
 * @param orderKey  a string that changes exactly when the item order changes (e.g. joined ids)
 */
export function useFlip(ref: RefObject<HTMLElement | null>, selector: string, orderKey: string): void {
  const last = useRef(new WeakMap<Element, Pos>())
  const prevKey = useRef(orderKey)

  // No dependency list: positions must be recorded on every commit so the next reorder has a true "first".
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const reordered = prevKey.current !== orderKey
    prevKey.current = orderKey
    const animate = reordered && !effectiveReduceMotion()
    const base = root.getBoundingClientRect()

    root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      const r = el.getBoundingClientRect()
      const now: Pos = { x: r.left - base.left + root.scrollLeft, y: r.top - base.top + root.scrollTop }
      const before = last.current.get(el)
      last.current.set(el, now)
      if (!animate || !before || typeof el.animate !== 'function') return
      const dx = before.x - now.x
      const dy = before.y - now.y
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
        duration: 340,
        easing: 'cubic-bezier(.3, 1.2, .4, 1)',
      })
    })
  })
}
