import { useEffect, useState, useSyncExternalStore } from 'react'

/** matchMedia as a hook. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => (typeof matchMedia === 'function' ? matchMedia(query).matches : false))
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia(query)
    const f = () => setOn(mq.matches)
    f()
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [query])
  return on
}
export const useIsMobile = () => useMedia('(max-width: 767px)')

/* ---- Sidebar collapsed (desktop). Same key 1.4 uses, so the choice carries over. ---- */
const COLLAPSE_KEY = 'sc.sidebarCollapsed'
const subs = new Set<() => void>()
let collapsed = (() => { try { return localStorage.getItem(COLLAPSE_KEY) === '1' } catch { return false } })()
export function setCollapsed(v: boolean) {
  collapsed = v
  try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0') } catch { /* not persisted */ }
  subs.forEach((f) => f())
}
export function useCollapsed(): boolean {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => collapsed)
}

/* ---- Pin order. 1.4 pins are a per-conversation boolean (server) and the order is by recency; the
   hand-made order of the pinned block is a per-viewer convenience, so it lives in localStorage. ---- */
const PIN_KEY = 'sc.pinOrder'
const pinSubs = new Set<() => void>()
function readPins(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((n) => typeof n === 'number') : []
  } catch { return [] }
}
let pinOrder = readPins()
export function setPinOrder(ids: number[]) {
  pinOrder = ids
  try { localStorage.setItem(PIN_KEY, JSON.stringify(ids)) } catch { /* not persisted */ }
  pinSubs.forEach((f) => f())
}
export function usePinOrder(): number[] {
  return useSyncExternalStore((f) => { pinSubs.add(f); return () => { pinSubs.delete(f) } }, () => pinOrder)
}

/** Tab ids -> data-testid, applied to ds Dock buttons (the ds Dock has no testid prop). */
export function useDockTestIds(ref: { current: HTMLElement | null }, ids: string[], key: string) {
  useEffect(() => {
    const items = ref.current?.querySelectorAll<HTMLElement>('.ds-dock-item')
    items?.forEach((el, i) => { if (ids[i]) el.dataset.testid = ids[i] })
  }, [ref, key]) // eslint-disable-line react-hooks/exhaustive-deps
}
