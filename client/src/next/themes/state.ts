import { useEffect, useState } from 'react'
import { fetchThemes, sharedThemes, type ThemeInfo, type ThemeState } from '../../palette'
import { useResolvedTheme } from '../../theme'
import { applyTheme } from './apply'
import { THEMES, ULTRA_GATE_ID, themeDef } from './data'

/** One /themes request per page load (1.4 asks the same endpoint from the gallery). Call refreshThemeState to re-ask. */
let pending: Promise<ThemeState> | null = null
const listeners = new Set<(s: ThemeState) => void>() // open pickers, told when a purchase re-asks
export function loadThemeState(force = false): Promise<ThemeState> {
  if (!pending || force) {
    pending = (force ? fetchThemes() : sharedThemes()).catch((e) => { pending = null; throw e })
    void pending.then((s) => listeners.forEach((f) => f(s)), () => undefined)
  }
  return pending
}

export interface Gate {
  unlocked: boolean
  /** Staff gift. */
  granted: boolean
  info: ThemeInfo | null
}

/**
 * Whether a theme can be used. 1.4 ids come straight from the server. ULTRA themes added in 1.5 share the 1.4 `ultra`
 * gate (every achievement, or a staff grant). Ids the server does not know yet are treated as free.
 */
export function themeGate(state: ThemeState | null, id: string): Gate {
  if (!state) return { unlocked: themeDef(id).kind === 'regular' && !state, granted: false, info: null }
  const own = state.themes.find((t) => t.id === id)
  if (own) return { unlocked: own.unlocked, granted: !!own.granted, info: own }
  if (themeDef(id).kind === 'ultra') {
    const g = state.themes.find((t) => t.id === ULTRA_GATE_ID)
    return { unlocked: !!g?.unlocked, granted: !!g?.granted, info: g ?? null }
  }
  return { unlocked: true, granted: false, info: null }
}

/**
 * MAX motion gate. If the server lists a `max` entry (the grant type the lead must add) that decides.
 * Until then MAX follows ULTRA: every achievement, or the staff's ULTRA grant.
 */
export function maxGate(state: ThemeState | null): Gate {
  if (!state) return { unlocked: false, granted: false, info: null }
  const own = state.themes.find((t) => t.id === 'max')
  if (own) return { unlocked: own.unlocked, granted: !!own.granted, info: own }
  const g = state.themes.find((t) => t.id === ULTRA_GATE_ID)
  return { unlocked: !!g?.unlocked, granted: !!g?.granted, info: g ?? null }
}

export function useThemeState(override?: ThemeState): { state: ThemeState | null; error: boolean } {
  const [state, setState] = useState<ThemeState | null>(override ?? null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (override) return
    let live = true
    loadThemeState().then((s) => { if (live) setState(s) }, () => { if (live) setError(true) })
    listeners.add(setState)
    return () => { live = false; listeners.delete(setState) }
  }, [override])
  return { state: override ?? state, error }
}

/** Keeps <html> on the chosen theme, re-applying when the light/dark mode changes. */
export function useApplyTheme(id: string | null | undefined): void {
  const scheme = useResolvedTheme()
  useEffect(() => { applyTheme(id, scheme) }, [id, scheme])
}

export const ALL_THEME_IDS = THEMES.map((t) => t.id)
