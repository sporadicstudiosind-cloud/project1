import type { HTMLAttributes, ReactNode } from 'react'
import { useBump } from './useBump'

interface BumpProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** The value to watch. The span pops (see `.motion-bump` in motion.css) each time it changes. */
  value: unknown
  up?: boolean
  children?: ReactNode
}

/**
 * Inline span that pops when `value` changes. It is remounted on each change (the key changes), so the
 * CSS animation replays. The first render has no data-bump, so nothing animates on mount or history load.
 */
export function Bump({ value, up = false, className, children, ...rest }: BumpProps) {
  const n = useBump(value, up)
  return (
    <span
      key={n}
      className={className ? `${className} motion-bump` : 'motion-bump'}
      data-bump={n > 0 ? '' : undefined}
      {...rest}
    >
      {children}
    </span>
  )
}
