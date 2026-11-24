import { useEffect, useLayoutEffect, useRef } from 'react'

/*
 * One document-level Escape handler for all overlays. Only the most recently opened overlay
 * (top of the stack) receives Escape, so a menu inside a dialog closes first, then the dialog.
 * An Escape that some element already handled (defaultPrevented) is ignored.
 */
interface Entry {
  onEscape: () => void
}

const stack: Entry[] = []

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || stack.length === 0) return
  e.preventDefault()
  stack[stack.length - 1].onEscape()
}

if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown)

/** Calls onEscape when Escape is pressed and this overlay is the topmost active one. */
export function useEscape(onEscape: () => void, active = true) {
  const latest = useRef(onEscape)
  useLayoutEffect(() => {
    latest.current = onEscape
  })
  useEffect(() => {
    if (!active) return
    const entry: Entry = { onEscape: () => latest.current() }
    stack.push(entry)
    return () => {
      const index = stack.indexOf(entry)
      if (index >= 0) stack.splice(index, 1)
    }
  }, [active])
}
