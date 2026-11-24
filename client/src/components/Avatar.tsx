import { useState, type CSSProperties } from 'react'
import { initials, presenceLabel, presenceState } from '../conv'
import type { UserStatus } from '../types'

interface AvatarProps {
  name: string
  color: string
  url?: string | null
  size?: number
}

// ---- contrast helpers (local; ui-color.ts is not in the tree) ----

type RGB = [number, number, number]

function parseColor(input: string): RGB | null {
  const c = input.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((x) => x + x).join('') : hex[1]
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  const hsl = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/i.exec(c)
  if (hsl) {
    const h = ((Number(hsl[1]) % 360) + 360) % 360
    const s = Number(hsl[2]) / 100
    const l = Number(hsl[3]) / 100
    const k = (n: number) => (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
    return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)) as RGB
  }
  return null
}

function luminance([r, g, b]: RGB): number {
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: RGB, b: RGB): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const INK = '#1b1d27'
const WHITE = '#ffffff'

/**
 * Picks initials ink for an avatar background. Chooses whichever of ink or white contrasts more;
 * if neither reaches 4.5:1 the background is darkened step by step until one does.
 */
export function avatarTone(input: string): { background: string; color: string } {
  const bg = parseColor(input)
  if (!bg) return { background: input, color: WHITE }
  let cur = bg
  for (let step = 0; step <= 10; step++) {
    const onInk = contrast(cur, parseColor(INK)!)
    const onWhite = contrast(cur, [255, 255, 255])
    if (onWhite >= 4.5 || onInk >= 4.5) {
      const color = onWhite >= onInk ? WHITE : INK
      const background = step === 0 ? input : `rgb(${cur.map(Math.round).join(' ')})`
      return { background, color }
    }
    cur = cur.map((v) => v * 0.9) as RGB
  }
  return { background: `rgb(${cur.map(Math.round).join(' ')})`, color: WHITE }
}

export function Avatar({ name, color, url, size = 40 }: AvatarProps) {
  // Falls back to initials if the photo fails to load; keyed by URL so a new photo gets a fresh try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const showPhoto = !!url && failedUrl !== url
  const tone = avatarTone(color)
  const style: CSSProperties = {
    width: size,
    height: size,
    background: tone.background,
    color: tone.color,
    fontSize: Math.round(size * 0.38),
  }
  return (
    <div className="avatar" style={style} aria-hidden="true">
      {showPhoto ? (
        <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(url)} />
      ) : (
        initials(name)
      )}
    </div>
  )
}

interface PresenceDotProps {
  user: { online: boolean; status: UserStatus; lastSeen: number | null }
}

/** Presence is conveyed by shape as well as colour: solid = online, half = away, bar = do not disturb, hollow = offline. */
export function PresenceDot({ user }: PresenceDotProps) {
  const state = presenceState(user)
  const label = presenceLabel(user)
  return (
    <span
      className={`presence-dot ${state}`}
      data-testid="presence-dot"
      data-status={state}
      role="img"
      aria-label={label}
      title={label}
    />
  )
}
