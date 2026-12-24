import { THEME_BY_ID, DEFAULT_THEME_ID, type Seed } from './data'
import type { Scheme } from '../../ds'
import { ART_NAMES, artTokens } from './art'

/* Colour maths for turning a Seed into the full set of --ds-* colour tokens. Colour tokens only: never layout. */
type RGB = [number, number, number]
const hex = (h: string): RGB => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255] }
const toHex = (c: RGB) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')
const mix = (a: string, b: string, t: number) => { const x = hex(a), y = hex(b); return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as RGB) }
const lum = (h: string) => { const [r, g, b] = hex(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const rgba = (h: string, a: number) => { const [r, g, b] = hex(h); return `rgba(${r}, ${g}, ${b}, ${a})` }

/** Moves `c` toward `toward` until it reaches `min` contrast against `bg` (or gives up at the end of the range). */
function reach(c: string, toward: string, bg: string, min: number): string {
  for (let t = 0; t <= 1.001; t += 0.05) { const m = mix(c, toward, t); if (contrast(m, bg) >= min) return m }
  return toward
}

export type TokenMap = Record<string, string>

export function buildTokens(seed: Seed, scheme: Scheme): TokenMap {
  const [bg, surface, text, accent, a2, a3, g1, g2] = seed
  const dark = scheme === 'dark'
  const white = '#ffffff', black = '#000000'
  const surface2 = dark ? mix(surface, white, 0.07) : mix(bg, accent, 0.1)
  const textMuted = reach(mix(text, bg, 0.3), text, surface, 4.7)
  const border = dark ? mix(surface, white, 0.1) : mix(bg, text, 0.12)
  const borderStrong = reach(mix(bg, text, 0.35), text, bg, 3.1)
  const hover = dark ? mix(accent, white, 0.16) : mix(accent, black, 0.14)
  const accentText = dark ? reach(accent, white, surface, 6.6) : reach(accent, black, surface, 5.6)
  const onAccent = contrast(white, accent) >= 4.5 ? white : contrast('#14101f', accent) >= 4.5 ? '#14101f' : black
  const top = mix(accent, white, 0.14), end = mix(accent, a2, 0.6)
  // Selected rows and chips: accent text on this tint must stay readable in every theme.
  const tint = reach(dark ? mix(surface, accent, 0.3) : mix(white, accent, 0.14), surface, accentText, 4.6)
  const shadow = dark ? [0, 0, 0] : hex(mix(mix(text, black, 0.2), accent, 0.35))
  return {
    '--ds-bg': bg, '--ds-bg-glow-1': g1, '--ds-bg-glow-2': g2,
    '--ds-surface': surface, '--ds-surface-2': surface2,
    '--ds-glass': rgba(surface, 0.5), '--ds-glass-border': dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.85)',
    '--ds-border': border, '--ds-border-strong': borderStrong,
    '--ds-text': text, '--ds-text-muted': textMuted,
    '--ds-accent': accent, '--ds-accent-hover': hover, '--ds-accent-2': a2, '--ds-accent-3': a3,
    '--ds-accent-grad': `linear-gradient(135deg, ${top} 0%, ${accent} 55%, ${end} 100%)`,
    '--ds-accent-grad-hover': `linear-gradient(135deg, ${mix(top, white, 0.1)} 0%, ${hover} 55%, ${mix(end, white, 0.1)} 100%)`,
    '--ds-accent-text': accentText, '--ds-accent-tint': tint, '--ds-accent-contrast': onAccent, '--ds-focus': accentText,
    '--ds-bubble-me': accent, '--ds-bubble-me-text': onAccent,
    '--ds-bubble-them': surface2, '--ds-bubble-them-text': text,
    '--ds-scrim': dark ? 'rgba(0, 0, 0, 0.6)' : rgba(mix(text, black, 0.5), 0.45),
    '--ds-shadow-color': shadow.join(', '),
  }
}

/** The theme's artwork, tinted towards its background so it never competes with text. */
function art(id: string, seed: Seed, scheme: Scheme): TokenMap {
  const [bg, , , accent, a2, a3, g1, g2] = seed
  const s = scheme === 'dark' ? 0.24 : 0.2, h = scheme === 'dark' ? 0.42 : 0.4
  return artTokens(id, { a: mix(bg, accent, s), b: mix(bg, a2, s + 0.04), c: mix(bg, a3, s + 0.1) }, { a: mix(bg, g1, h), b: mix(bg, g2, h + 0.06), c: mix(bg, g1, h + 0.16) })
}

/** Turns the hue of a colour (degrees), keeping how light and strong it is. Used for the partners of a chosen accent. */
function turn(h: string, deg: number): string {
  const [r, g, b] = hex(h).map((v) => v / 255); const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min
  if (!d) return h
  const s = d / (1 - Math.abs(2 * l - 1)); let H = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  H = ((H * 60 + deg) % 360 + 360) % 360
  const f = (n: number) => { const k = (n + H / 30) % 12; return (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255 }
  return toHex([f(0), f(8), f(4)])
}
/** A theme's colours rebuilt around the person's own accent. It is nudged until buttons stand out from the surface. */
function withAccent(seed: Seed, own: string, scheme: Scheme): Seed {
  const [bg, surface, text, , , , g1, g2] = seed
  const dark = scheme === 'dark'
  const accent = reach(own, dark ? '#ffffff' : '#000000', surface, dark ? 3 : 3.1)
  return [bg, surface, text, accent, turn(accent, 42), turn(accent, -48), mix(g1, accent, dark ? 0.4 : 0.3), mix(g2, turn(accent, 42), 0.3)]
}

const cache = new Map<string, TokenMap>()
/** Token overrides for a theme + scheme. Only artwork for the default OG theme (the design-system colours already are OG). */
export function tokensFor(id: string, scheme: Scheme, accent: string | null = null): TokenMap {
  const def = THEME_BY_ID[id]
  if (!def) return {}
  if (accent) { const seed = withAccent(scheme === 'dark' ? def.dark : def.light, accent, scheme); return { ...buildTokens(seed, scheme), ...art(id, seed, scheme) } }
  const key = id + scheme
  let t = cache.get(key)
  if (!t) { const seed = scheme === 'dark' ? def.dark : def.light; t = { ...(id === DEFAULT_THEME_ID ? {} : buildTokens(seed, scheme)), ...art(id, seed, scheme) }; cache.set(key, t) }
  return t
}
/** Every token name a theme may set (used to clear stale ones on switch). */
export const ALL_TOKEN_NAMES = [...Object.keys(buildTokens(THEME_BY_ID[DEFAULT_THEME_ID].light, 'light')), ...ART_NAMES]

/** Like tokensFor but always complete (OG included), for scoped mini-previews. */
export function previewTokens(id: string, scheme: Scheme): TokenMap {
  const def = THEME_BY_ID[id] ?? THEME_BY_ID[DEFAULT_THEME_ID]
  const seed = scheme === 'dark' ? def.dark : def.light
  return { ...buildTokens(seed, scheme), ...art(def.id, seed, scheme) }
}
