import { useSyncExternalStore } from 'react'

/** iMessage-style multi-select for bulk delete: one conversation at a time, a set of message ids. */
type Sel = { convId: number | null; ids: ReadonlySet<number> }
let state: Sel = { convId: null, ids: new Set() }
const subs = new Set<() => void>()
const set = (next: Sel) => { state = next; subs.forEach((f) => f()) }

export const selection = {
  start(convId: number, id: number) { set({ convId, ids: new Set([id]) }) },
  toggle(id: number) {
    const ids = new Set(state.ids)
    if (ids.has(id)) ids.delete(id)
    else ids.add(id)
    set({ ...state, ids })
  },
  clear() { if (state.convId !== null) set({ convId: null, ids: new Set() }) },
}

export function useSelection(): Sel {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => state)
}
