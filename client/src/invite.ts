import { useSyncExternalStore } from 'react'
import { req } from './api'
import type { Me, PublicUser } from './types'

/* Member invites and credits (server: referrals). An invite link is <site>/?i=<code>. */
export type EffectId = 'glow' | 'pulse' | 'ice' | 'fire' | 'rainbow' | 'gold' | 'ocean' | 'toxic' | 'neon' | 'galaxy'
export const EFFECT_NAMES: Record<EffectId, string> = { glow: 'Glow', pulse: 'Pulse', ice: 'Ice', fire: 'Fire', rainbow: 'Rainbow', gold: 'Gold', ocean: 'Ocean', toxic: 'Toxic', neon: 'Neon', galaxy: 'Galaxy' }
export type ItemKind = 'title' | 'bubble' | 'send' | 'sound' | 'tag'
export type GiftKind = Exclude<ItemKind, 'tag'> | 'effect' | 'color' | 'theme'
export interface Inviter { displayName: string; avatarUrl: string | null; avatarColor: string }
export interface Referrals {
  code: string
  credits: number
  rewards: { inviter: number; invitee: number; messages: number }
  friends: { user: PublicUser; status: 'pending' | 'rewarded' | 'same_device'; joinedAt: number }[]
  invitedBy: PublicUser | null
  earned: number
  achievements: { id: string; title: string; emoji: string; label: string; progress: number; count: number; reward: number; done: boolean }[]
  top: { user: PublicUser; earned: number }[]
  effects: { id: EffectId; price: number; owned: boolean }[]
  effect: string | null
  colors: { id: string; hex: string; price: number; owned: boolean }[]
  items: { kind: ItemKind; id: string; name: string; price: number; hex?: string; owned: boolean; /** Unlocked by a group with this many active people, never sold. */ goal?: number; /** Earned by trading in this set of items. */ set?: string; /** Credits you must hold to get it. */ tier?: number }[]
  wearing: { title?: string; bubble?: string; send?: string; tag?: string }
  /** The name colour I wear (#rrggbb). */
  color: string | null
}

// ---- the link someone arrived with: remembered until they sign up, and taken out of the address bar ----
const KEY = 'sc-ref'
let ref: string | null = null
try {
  const url = new URL(location.href)
  const i = (url.searchParams.get('i') ?? '').toLowerCase()
  if (/^[a-z0-9]{4,16}$/.test(i)) { ref = i; localStorage.setItem(KEY, i) } else ref = localStorage.getItem(KEY)
  if (url.searchParams.has('i')) { url.searchParams.delete('i'); history.replaceState(history.state, '', url) }
} catch { /* storage blocked: `ref` still works for this visit */ }
export const savedRef = () => ref
export function clearRef() { ref = null; try { localStorage.removeItem(KEY) } catch { /* blocked */ } }
export async function fetchInviter(): Promise<Inviter | null> {
  if (!ref) return null
  try { return (await req<{ inviter: Inviter | null }>('GET', `/referrals/code/${ref}`)).inviter } catch { return null }
}

// ---- my invites ----
let data: Referrals | null = null
const subs = new Set<() => void>()
const set = (d: Referrals | null) => { data = d; got = Date.now(); subs.forEach((f) => f()) }
export const useReferrals = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => data)
export const hasReferrals = () => data !== null
/** For screens that only need the numbers to be there: one request however many of them open at once. */
let flight: Promise<void> | null = null
let got = 0
export const ensureReferrals = (maxAge = Infinity): Promise<void> => (data && Date.now() - got < maxAge ? Promise.resolve() : (flight ??= loadReferrals().finally(() => { flight = null })))
export const resetReferrals = () => set(null)
export async function loadReferrals() { set(await req<Referrals>('GET', '/referrals')) }
export async function wearEffect(effect: EffectId | null, buy = false): Promise<Me> {
  const { user, ...rest } = await req<Referrals & { user: Me }>('POST', '/referrals/effect', { effect, ...(buy ? { buy } : {}) })
  set(rest)
  return user
}
export async function wearColor(color: string | null, buy = false): Promise<Me> {
  const { user, ...rest } = await req<Referrals & { user: Me }>('POST', '/referrals/color', { color, ...(buy ? { buy } : {}) })
  set(rest)
  return user
}
export async function wearItem(kind: ItemKind, id: string | null, buy = false): Promise<Me> {
  const { user, ...rest } = await req<Referrals & { user: Me }>('POST', '/referrals/item', { kind, id, ...(buy ? { buy } : {}) })
  set(rest)
  return user
}
export async function sendGift(conversationId: number, kind: GiftKind, id: string) { set(await req<Referrals>('POST', '/referrals/gift', { conversationId, kind, id })) }
// Opening the shop to gift one person: the shop picks this up once.
let giftTarget: number | null = null
export const takeGiftTarget = () => { const t = giftTarget; giftTarget = null; return t }
export const openGift = (userId: number) => { giftTarget = userId; openCredits('shop') }
export async function buyTheme(theme: string) { set(await req<Referrals>('POST', '/referrals/theme', { theme })) }
/** Opens the Credits sheet from anywhere (1.5+ design only: classic has no shop, so callers check hasShop). */
export const CREDITS_EVENT = 'sillychat:credits'
export type CreditsTab = 'invite' | 'shop' | 'items' | 'goals' | 'top'
export const openCredits = (tab: CreditsTab = 'shop') => { window.dispatchEvent(new CustomEvent<CreditsTab>(CREDITS_EVENT, { detail: tab })) }
export const hasShop = () => document.querySelector('.nx-root') !== null
export const inviteLink = (code: string) => `${location.origin}/?i=${code}`
