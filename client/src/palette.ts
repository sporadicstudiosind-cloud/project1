import { viewed } from './viewAsState'
import { api, req } from './api'
import { toast } from './ui'
import type { Me } from './types'

export interface ThemeInfo {
  id: string
  name: string
  requirement: { stat: string; count: number; label: string } | null
  progress: number | null
  unlocked: boolean
  /** Unlocked manually by staff. */
  granted?: boolean
  achievement?: { title: string; emoji: string } | null
  /** Credits to unlock it; null = not for sale. */
  price?: number | null
  /** Bought with credits. */
  owned?: boolean
}
export interface ThemeState {
  themes: ThemeInfo[]
  stats: Record<string, number>
  unlockAll: boolean
  defaultTheme: string
}

/** Swatches for the gallery cards: [background, surface, accent, highlight]. */
export const SWATCH: Record<string, [string, string, string, string]> = {
  bubblegum: ['#f7f3fb', '#ffffff', '#d61f5e', '#ffd84d'],
  ocean: ['#eef6f9', '#ffffff', '#0b6e99', '#7ee0d2'],
  forest: ['#f1f5ef', '#ffffff', '#2f7a4b', '#e9d66b'],
  sunset: ['#fff4ee', '#ffffff', '#c2410c', '#ffc94d'],
  retro: ['#eef1ea', '#ffffff', '#127a74', '#f2b632'],
  aurora: ['#f2f5ff', '#ffffff', '#6d28d9', '#5eead4'],
  mono: ['#f4f4f5', '#ffffff', '#18181b', '#e4e4e7'],
  royal: ['#f3f5fb', '#ffffff', '#1e3a8a', '#f5c542'],
  neon: ['#0a0a14', '#12121f', '#d61f7f', '#22d3ee'],
  matcha: ['#eef3e2', '#fbfdf6', '#4a6b1f', '#f3d98b'],
  lagoon: ['#e4f6f5', '#ffffff', '#0b7285', '#ff8f73'],
  cherry: ['#fff0f2', '#ffffff', '#b91c3c', '#ffd1dc'],
  candy: ['#fdf0fb', '#ffffff', '#a21caf', '#7dd3fc'],
  space: ['#070816', '#10122a', '#6d4aff', '#ffb86b'],
  ember: ['#150c09', '#221410', '#c2410c', '#fbbf24'],
  peach: ['#fff3ec', '#ffffff', '#b8432a', '#ffcba4'],
  glacier: ['#eef5fb', '#ffffff', '#2563a8', '#bfe6ff'],
  lavender: ['#f6f1fc', '#ffffff', '#7c3fc2', '#e7d4ff'],
  midnight: ['#0b0d14', '#131722', '#3e5bd0', '#c9d4ff'],
  golden: ['#fff8e6', '#fffdf6', '#9a5b00', '#ffd36b'],
  deepsea: ['#04141a', '#082127', '#0b7a82', '#5eead4'],
  mint: ['#effaf5', '#ffffff', '#0e9f6e', '#a7f3d0'],
  citrus: ['#fffbe8', '#ffffff', '#b45309', '#fde047'],
  cocoa: ['#f6efe9', '#fffcf9', '#8a4b2a', '#e6c9a8'],
  grape: ['#f5f0fb', '#ffffff', '#6b21a8', '#d8b4fe'],
  ultra: ['#07060f', '#14112a', '#8b5cf6', '#22d3ee'],
}

const CACHE = 'sillychat-palette'
const SEEN = 'sillychat-unlocked'
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* storage blocked */ } },
}

/** Puts a palette on the page. `animate` cross-fades colours (only for a user's own choice). */
export function applyPalette(id: string, animate = false): void {
  const root = document.documentElement
  if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.setAttribute('data-palette-switching', '')
    window.setTimeout(() => root.removeAttribute('data-palette-switching'), 420)
  }
  if (!id || id === 'bubblegum') delete root.dataset.palette
  else root.dataset.palette = id
  store.set(CACHE, id || 'bubblegum')
}

/** Applies the last palette straight away on load, before the account arrives (no flash). */
export function initPalette(): void {
  const cached = store.get(CACHE)
  if (cached) applyPalette(cached)
}

export const effectivePalette = (me: Pick<Me, 'theme'> | null, defaultTheme?: string) =>
  me?.theme || defaultTheme || 'bubblegum'

export const fetchThemes = () => req<ThemeState>('GET', '/themes')
let shared: { at: number; p: Promise<ThemeState> } | null = null
export const forgetThemes = () => { shared = null }
/** The same answer for everything that asks within a few seconds (startup asks from three places). */
export function sharedThemes(): Promise<ThemeState> {
  if (!shared || Date.now() - shared.at > 15_000) {
    const mine = { at: Date.now(), p: fetchThemes() }
    shared = mine
    mine.p.catch(() => { if (shared === mine) shared = null })
  }
  return shared.p
}

export async function chooseTheme(id: string | null, defaultTheme: string) {
  const { user } = await api.updateMe({ theme: id })
  applyPalette(id || defaultTheme, true)
  return user
}

/**
 * Checks for newly unlocked themes and shows one toast for each. The first check on a device only records
 * what is already unlocked, so nobody gets a pile of toasts on their first visit.
 */
export async function checkUnlocks(onUse: (id: string) => void): Promise<void> {
  if (viewed()) return // unlocks of the person I am viewing as are not mine
  let state: ThemeState
  try { state = await sharedThemes() } catch { return }
  if (state.unlockAll) return
  const earned = state.themes.filter((t) => t.unlocked && t.requirement && !t.owned && !t.id.startsWith('ultra-')).map((t) => t.id)
  const raw = store.get(SEEN)
  store.set(SEEN, JSON.stringify(earned))
  if (raw === null) return
  let seen: string[] = []
  try { seen = JSON.parse(raw) } catch { seen = [] }
  for (const id of earned.filter((x) => !seen.includes(x))) {
    const t = state.themes.find((x) => x.id === id)!
    const a = t.achievement
    toast.action(`${t.name} theme unlocked`, { title: a ? `Achievement unlocked: ${a.emoji} ${a.title}` : 'New theme unlocked', label: 'Use it', onClick: () => onUse(id), duration: 9000, notify: 'theme' })
  }
}
