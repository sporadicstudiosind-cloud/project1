import { useEffect, useState } from 'react'
import { Button } from '../../ds'
import { Logo } from './Logo'
import './screens.css'

export interface OfflineProps {
  /** Epoch ms of the next automatic retry; omit while a retry is running. */
  nextRetryAt?: number | null
  /** True while a reconnect attempt is in flight. */
  retrying?: boolean
  attempt?: number
  onRetry?: () => void
  /** 'banner' sits at the top of the app; 'screen' fills the page. */
  variant?: 'banner' | 'screen'
}

export function Offline({ nextRetryAt, retrying, attempt = 0, onRetry, variant = 'banner' }: OfflineProps) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!nextRetryAt) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [nextRetryAt])
  const secs = nextRetryAt ? Math.max(0, Math.ceil((nextRetryAt - now) / 1000)) : 0
  const status = retrying ? 'Reconnecting…' : nextRetryAt ? `Trying again in ${secs}s` : 'Waiting for the network…'
  const detail = attempt > 1 ? ` (attempt ${attempt})` : ''
  const retryBtn = onRetry && (
    <Button size="sm" variant="secondary" onClick={onRetry} loading={retrying} data-testid="offline-retry">Retry now</Button>
  )
  if (variant === 'banner') {
    return (
      <div className="sc-offline-banner ds-glass" role="status" aria-live="polite" data-testid="offline-banner">
        <span className={`sc-offline-dot${retrying ? ' is-live' : ''}`} aria-hidden="true" />
        <span className="sc-offline-text"><b>You're offline.</b> Your messages are safe. {status}{detail}</span>
        {retryBtn}
      </div>
    )
  }
  return (
    <div className="sc-screen ds-root" data-testid="offline-screen">
      <div className="ds-blobs" aria-hidden="true"><span className="ds-blob ds-blob--1" /><span className="ds-blob ds-blob--2" /><span className="ds-blob ds-blob--3" /></div>
      <div className="sc-card ds-glass sc-center" role="status" aria-live="polite">
        <div className="sc-emoji" aria-hidden="true"><Logo size={72} className="sc-logo-dim" /></div>
        <h1 className="sc-h1">The bubbles lost the signal</h1>
        <p className="sc-sub">We can't reach SillyChat right now. {status}{detail}</p>
        {retryBtn}
      </div>
    </div>
  )
}
