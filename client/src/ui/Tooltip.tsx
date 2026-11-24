import {
  cloneElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
} from 'react'
import { createPortal } from 'react-dom'

export interface TooltipProps {
  label: string
  /** A single element. It receives aria-describedby and the hover and focus handlers. */
  children: ReactElement
  /** Hover delay in ms. Keyboard focus shows the tooltip at once. */
  delay?: number
}

/**
 * Tooltip shown on hover (after a delay) and on keyboard focus. Escape dismisses it. The label is
 * linked with aria-describedby. Use it instead of a native title on icon buttons, and keep the
 * accessible name in aria-label.
 */
export function Tooltip({ label, children, delay = 400 }: TooltipProps) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)

  const clearTimer = () => {
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current)
      timer.current = undefined
    }
  }
  const show = (el: HTMLElement, immediate: boolean) => {
    clearTimer()
    if (immediate) setAnchor(el)
    else timer.current = window.setTimeout(() => setAnchor(el), delay)
  }
  const hide = () => {
    clearTimer()
    setAnchor(null)
  }

  useEffect(() => clearTimer, [])

  // While visible: Escape dismisses it (without also closing an enclosing dialog), and scroll or resize hides it.
  useEffect(() => {
    if (!anchor) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setAnchor(null)
    }
    const onMove = () => setAnchor(null)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [anchor])

  useLayoutEffect(() => {
    const tip = tipRef.current
    if (!anchor || !tip) {
      setPos(null)
      return
    }
    const a = anchor.getBoundingClientRect()
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    const edge = 8
    const gap = 6
    let top = a.top - gap - h
    if (top < edge) top = a.bottom + gap
    const left = Math.min(Math.max(edge, a.left + a.width / 2 - w / 2), window.innerWidth - edge - w)
    setPos({ left, top })
  }, [anchor])

  const own = children.props as {
    'aria-describedby'?: string
    onPointerEnter?: (e: PointerEvent<HTMLElement>) => void
    onPointerLeave?: (e: PointerEvent<HTMLElement>) => void
    onFocus?: (e: FocusEvent<HTMLElement>) => void
    onBlur?: (e: FocusEvent<HTMLElement>) => void
  }
  const describedBy = [own['aria-describedby'], anchor ? id : undefined].filter(Boolean).join(' ') || undefined

  const trigger = cloneElement(children as ReactElement<Record<string, unknown>>, {
    'aria-describedby': describedBy,
    onPointerEnter: (e: PointerEvent<HTMLElement>) => {
      own.onPointerEnter?.(e)
      if (e.pointerType !== 'touch') show(e.currentTarget, false)
    },
    onPointerLeave: (e: PointerEvent<HTMLElement>) => {
      own.onPointerLeave?.(e)
      hide()
    },
    onFocus: (e: FocusEvent<HTMLElement>) => {
      own.onFocus?.(e)
      if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, true)
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      own.onBlur?.(e)
      hide()
    },
  })

  return (
    <>
      {trigger}
      {anchor &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            className={`ui-tooltip${pos ? ' is-placed' : ''}`}
            style={{ left: pos?.left ?? 0, top: pos?.top ?? 0 }}
          >
            {label}
          </div>,
          document.body,
        )}
    </>
  )
}
