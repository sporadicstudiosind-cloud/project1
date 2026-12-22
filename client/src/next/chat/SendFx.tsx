import { useEffect, useState, type CSSProperties } from 'react'
import './sendfx.css'

export const SEND_FX = ['slam', 'spin', 'hearts', 'stars', 'confetti', 'fireworks']
const COLORS = ['#ff4d6d', '#ffb703', '#22c55e', '#0ea5e9', '#a855f7', '#f97316']
const GLYPH: Record<string, string> = { hearts: '♥', stars: '★', fireworks: '✦' }

/** Little pieces that fly out of a bubble once (hearts, stars, confetti). Slam and Flip are pure CSS on the bubble. */
export function SendFx({ fx }: { fx: string }) {
  const [on, setOn] = useState(true)
  const [bits] = useState(() => Array.from({ length: fx === 'confetti' || fx === 'fireworks' ? 20 : 10 }, (_, i) => ({
    x: Math.round((Math.random() - 0.5) * 220), y: Math.round(-40 - Math.random() * 90), r: Math.round(Math.random() * 540 - 270),
    left: `${Math.round(10 + Math.random() * 80)}%`, delay: `${Math.round(Math.random() * 140)}ms`, color: fx === 'hearts' ? '#f43f5e' : fx === 'stars' ? '#f59e0b' : COLORS[i % COLORS.length],
  })))
  useEffect(() => { const t = window.setTimeout(() => setOn(false), 1700); return () => window.clearTimeout(t) }, [])
  if (!on || fx === 'slam' || fx === 'spin') return null
  return (
    <span className="nx-bits" data-kind={fx} aria-hidden="true">
      {bits.map((b, i) => <i key={i} style={{ left: b.left, color: b.color, animationDelay: b.delay, ['--x' as string]: `${b.x}px`, ['--y' as string]: `${b.y}px`, ['--r' as string]: `${b.r}deg` } as CSSProperties}>{GLYPH[fx]}</i>)}
    </span>
  )
}
