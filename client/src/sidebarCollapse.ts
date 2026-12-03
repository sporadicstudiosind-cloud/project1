import { useSyncExternalStore } from 'react'

// Desktop-only "hide the sidebar" toggle, remembered per browser. Ctrl/Cmd+B toggles it.
const KEY = 'sc.sidebarCollapsed'
let collapsed = (() => { try { return localStorage.getItem(KEY) === '1' } catch { return false } })()
const subs = new Set<() => void>()

export function setSidebarCollapsed(v: boolean) {
  collapsed = v
  try { localStorage.setItem(KEY, v ? '1' : '0') } catch { /* private mode */ }
  subs.forEach((f) => f())
}
export function useSidebarCollapsed(): boolean {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => collapsed)
}
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
      const t = e.target as HTMLElement | null
      if (t?.closest?.('textarea,input,[contenteditable="true"]')) return // Ctrl+B is bold in the composer
      e.preventDefault()
      setSidebarCollapsed(!collapsed)
    }
  })
}
