import { useState } from 'react'

/**
 * A counter that rises whenever `value` changes after mount. Use it as a React key or a data attribute
 * to replay a one-shot CSS animation on change without replaying it on mount.
 *
 * With `up`, only increases count (an unread badge pops when it grows, not when it is read).
 * Uses the "adjust state while rendering" pattern, so it needs no refs and is safe under StrictMode.
 */
export function useBump<T>(value: T, up = false): number {
  const [state, setState] = useState({ value, n: 0 })
  if (Object.is(state.value, value)) return state.n

  const rose = typeof value === 'number' && typeof state.value === 'number' && value > state.value
  const n = up && !rose ? state.n : state.n + 1
  setState({ value, n })
  return n
}
