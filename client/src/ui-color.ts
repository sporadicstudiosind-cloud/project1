/**
 * Colour helpers for UI that paints text on a user-chosen background (avatars, tags, custom status).
 * Pure functions, no DOM. WCAG 2.x relative luminance and contrast ratio.
 */

/** Matches --text-1 in light mode (index.css). Ink for text on light fills. */
export const INK = '#1b1d27'
/** Matches --on-solid (index.css). */
export const WHITE = '#ffffff'

export type Rgb = [number, number, number]

/** Parses #rgb or #rrggbb (the leading # is optional). Returns null for anything else. */
export function parseHex(color: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return null
  let hex = m[1]
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
  const n = parseInt(hex, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function linearChannel(v: number): number {
  const c = v / 255
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(linearChannel)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio between two colours, 1 to 21. Returns null if either is not #hex. */
export function contrastRatio(a: string, b: string): number | null {
  const ra = parseHex(a)
  const rb = parseHex(b)
  if (!ra || !rb) return null
  const la = relativeLuminance(ra)
  const lb = relativeLuminance(rb)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/**
 * Text colour that reads best on `background`: INK or WHITE, whichever has the higher contrast.
 * Use it for initials and labels on user-chosen colours, for example:
 *   style={{ background: color, '--avatar-ink': readableTextColor(color) } as React.CSSProperties}
 * App.css reads --avatar-ink for .avatar. If the input is not #hex, WHITE is returned.
 *
 * Note: some mid-tone colours pass with neither ink nor white (for example #6366f1 and #a855f7).
 * Those need a darker colour upstream. Use contrastRatio() to check a palette.
 */
export function readableTextColor(background: string): string {
  const rgb = parseHex(background)
  if (!rgb) return WHITE
  const lum = relativeLuminance(rgb)
  const inkLum = relativeLuminance(parseHex(INK) as Rgb)
  const vsInk = (lum + 0.05) / (inkLum + 0.05)
  const vsWhite = 1.05 / (lum + 0.05)
  return vsInk >= vsWhite ? INK : WHITE
}
