import type { CSSProperties } from 'react'

/** Curated banner colours (all mid-tone so the avatar ring and card text stay readable around them). */
export const BANNER_SWATCHES = [
  '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#06b6d4',
  '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#64748b',
] as const

/** Background for the banner band. `fallback` is used when no banner colour is set (may be undefined). */
export function bannerStyle(color: string | null | undefined, fallback?: string): CSSProperties {
  if (color) return { background: `linear-gradient(135deg, ${color}, color-mix(in srgb, ${color} 55%, #ffffff))` }
  return { background: fallback ?? 'color-mix(in srgb, var(--text-3) 22%, transparent)' }
}
