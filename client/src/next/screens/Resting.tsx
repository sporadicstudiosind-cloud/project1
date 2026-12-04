import { useEffect, useState } from 'react'
import { Logo } from './Logo'
import './screens.css'

/** Next 00:00 UTC strictly after `now`. */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
}

export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`
  return `${s}s`
}

/** Shown when the database's daily cap is hit. Needs no API: everything is computed from the clock. */
export function Resting({ message }: { message?: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const target = nextUtcMidnight(now)
  const at = new Date(target).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return (
    <div className="sc-screen ds-root" data-testid="resting-screen">
      <div className="ds-blobs" aria-hidden="true"><span className="ds-blob ds-blob--1" /><span className="ds-blob ds-blob--2" /><span className="ds-blob ds-blob--3" /></div>
      <main className="sc-card ds-glass sc-center">
        <div className="sc-resting-logo"><Logo size={84} className="sc-logo-dim" /><span className="sc-zzz" aria-hidden="true">z<i>z</i><b>z</b></span></div>
        <h1 className="sc-h1">SillyChat is resting</h1>
        <p className="sc-sub">We've used up today's energy. A little nap and we'll be back, bright and bubbly.</p>
        {message && <p className="sc-owner-msg" data-testid="resting-message">{message}</p>}
        <p className="sc-countdown" role="timer" aria-live="off" data-testid="resting-countdown">
          back at {at}, in <b>{formatRemaining(target - now)}</b>
        </p>
      </main>
    </div>
  )
}

export default Resting
