import { useEffect, useState } from 'react'
import { effectiveReduceMotion } from '../components/settings/appearance'

/**
 * Keeps an element mounted for `ms` after `open` turns false, so an exit animation can play.
 *
 * - `present`: render the element while true.
 * - `closing`: true during the exit. Mark the element `data-closing` and `inert` so it cannot take
 *   pointer or keyboard input while it fades out.
 *
 * Under reduced motion (OS or app setting) the exit is skipped and the element unmounts at once, so
 * nothing lingers in the DOM. Entrances need no hook: they are CSS animations that run on mount.
 */
export function usePresence(open: boolean, ms: number): { present: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open)

  useEffect(() => {
    if (open) {
      if (!mounted) setMounted(true)
      return
    }
    if (!mounted) return
    const timer = window.setTimeout(() => setMounted(false), effectiveReduceMotion() ? 0 : ms)
    return () => window.clearTimeout(timer)
  }, [open, mounted, ms])

  return { present: open || mounted, closing: !open && mounted }
}
