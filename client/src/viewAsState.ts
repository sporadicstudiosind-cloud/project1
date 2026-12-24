import type { Me } from './types'

// ---- view as ---- Who is being viewed, and what requests may do meanwhile (used by api.ts; the start and exit are in viewAs.ts).
let viewing: Me | null = null
let full = false
const subs = new Set<() => void>()
export const viewed = () => viewing
export const viewedInFull = () => full
export const onViewed = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
export function setViewed(me: Me, all: boolean) { viewing = me; full = all; subs.forEach((f) => f()) }

/** Pages about the person themselves: answered as them (worker/src/view-as.ts keeps the same list). */
const THEIRS = /^\/(referrals|loot|themes|blocks|folders|announcements|home\/feed|users\/(suggested|search|\d+))(\?|$)/
const PRIVATE = /^\/(bookmarks|stars|scheduled)/
/** The header value to send, null for a normal request, or why it must not be sent at all. */
export function viewAsRule(method: string, path: string): { as: string | null; no?: string } {
  if (!viewing) return { as: null }
  if (method !== 'GET') return { as: null, no: 'You are only looking. Exit to change things.' }
  if (PRIVATE.test(path)) return { as: null, no: 'Saved and scheduled messages stay private.' }
  if (!THEIRS.test(path)) return { as: null }
  return full ? { as: String(viewing.id) } : { as: null, no: 'You need the View as an account permission to see this.' }
}
