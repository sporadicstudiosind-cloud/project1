import { useEffect, useState, type CSSProperties } from 'react'
import { loadReferrals, openCredits, useReferrals } from '../../invite'
import { Icon } from '../../ds'
import './sendfx.css'

/** gentle and loud are free, and only for one message at a time (hold the send button). */
export const SEND_FX = ['gentle', 'loud', 'slam', 'spin', 'hearts', 'stars', 'confetti', 'fireworks']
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
  if (!on || !['hearts', 'stars', 'confetti', 'fireworks'].includes(fx)) return null
  return (
    <span className="nx-bits" data-kind={fx} aria-hidden="true">
      {bits.map((b, i) => <i key={i} style={{ left: b.left, color: b.color, animationDelay: b.delay, ['--x' as string]: `${b.x}px`, ['--y' as string]: `${b.y}px`, ['--r' as string]: `${b.r}deg` } as CSSProperties}>{GLYPH[fx]}</i>)}
    </span>
  )
}

const NAMES: [string, string][] = [['gentle', 'Gentle'], ['loud', 'Loud'], ['slam', 'Slam'], ['spin', 'Flip'], ['hearts', 'Hearts'], ['stars', 'Stars'], ['confetti', 'Confetti'], ['fireworks', 'Fireworks']]
function Demo({ fx }: { fx: string }) {
  const [n, setN] = useState(0)
  return <span className="nx-fx-demo" data-play={n ? fx : undefined} key={n} onPointerEnter={() => setN((v) => v + 1)}><b>Hey!</b>{n > 0 && <SendFx fx={fx} />}</span>
}
/** Hold the send button: send this one message with an effect. */
export function FxPicker({ owner, onPick }: { owner: boolean; onPick: (fx: string | null) => void }) {
  const r = useReferrals()
  useEffect(() => { void loadReferrals().catch(() => undefined) }, [])
  return (
    <div className="nx-fxpick" role="group" aria-label="Send with an effect" data-testid="fx-picker">
      {NAMES.map(([id, name]) => {
        const item = r?.items.find((i) => i.kind === 'send' && i.id === id)
        const free = id === 'gentle' || id === 'loud'
        const mine = free || owner || !!item?.owned
        return (
          <button key={id} type="button" data-testid={`fx-${id}`} data-locked={mine ? undefined : ''} aria-label={mine ? `Send with ${name}` : `${name}, get it in the shop`} onClick={() => (mine ? onPick(id) : (onPick(null), openCredits('shop')))}>
            <Demo fx={id} /><span>{!mine && <Icon name="crown" size={12} />}{name}</span>
          </button>
        )
      })}
    </div>
  )
}
