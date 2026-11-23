import { useEffect, useState } from 'react'
import { useAppState } from '../../hooks'
import { fmtDateTime } from '../admin/shared'

/** The viewer's suspension end time while it is still in the future, else null. Re-checked every 15 s. */
export function useSuspendedUntil(): number | null {
  const until = useAppState().me?.suspendedUntil ?? null
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!until) return
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [until])

  return until !== null && until > now ? until : null
}

export function SuspendedBanner({ until }: { until: number }) {
  return (
    <div className="suspended-banner" role="alert" data-testid="suspended-banner">
      Your account is suspended until {fmtDateTime(until)}. You can read chats, but you can't send messages, react, or upload files for now.
    </div>
  )
}
