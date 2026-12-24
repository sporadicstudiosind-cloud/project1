import { useSyncExternalStore } from 'react'
import { req } from './api'

/* Items: daily finds, a member market and sets (server: loot). */
export interface Loot {
  ready: number; sent: number; needed: number; friendNeeded: number; friendMax: number; activeFriends: number; resetsAt: number
  mine: { id: number; item: string; price: number | null }[]
  sets: { id: string; name: string; reward: number; cap: number; inviteOnly: boolean; items: { id: string; name: string; emoji: string }[] }[]
  market: { id: number; item: string; price: number; seller: string; mine: boolean }[]
}
let data: Loot | null = null
let got = 0
const subs = new Set<() => void>()
const set = (d: Loot | null) => { data = d; got = Date.now(); subs.forEach((f) => f()) }
export const useLoot = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => data)
export const resetLoot = () => set(null)
export const loadLoot = async () => set(await req<Loot>('GET', '/loot'))
export async function claimLoot() { const { found, ...rest } = await req<Loot & { found: string[] }>('POST', '/loot/claim'); set(rest); return found }
export const sellLoot = async (id: number, price: number | null) => set(await req<Loot>('POST', '/loot/sell', { id, price }))
export const buyLoot = async (id: number, price: number) => set(await req<Loot>('POST', '/loot/buy', { id, price }))
export const tradeSet = async (id: string) => set(await req<Loot>('POST', '/loot/set', { set: id }))
export const itemInfo = (l: Loot, id: string) => { for (const s of l.sets) { const i = s.items.find((x) => x.id === id); if (i) return { ...i, set: s } } return null }
/** Home asks each time it opens: once a minute is plenty. */
export const freshLoot = async () => { if (!data || Date.now() - got > 60_000) await loadLoot() }
