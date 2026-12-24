import { useSyncExternalStore } from 'react'

/** How many staff requests wait for the owner's yes. A leaf module: set at sign-in, by live events and by the page itself. */
let n = 0
const subs = new Set<() => void>()
export function setStaffWaiting(v: number | ((n: number) => number)): void { n = typeof v === 'number' ? v : v(n); subs.forEach((f) => f()) }
export const useStaffWaiting = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => n)
