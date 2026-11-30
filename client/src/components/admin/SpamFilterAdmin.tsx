import { useEffect, useState } from 'react'
import { req } from '../../api'
import { can } from './access'
import type { Me } from '../../types'

/** ---- algo ---- Rules & filters: the near-duplicate (repeat) filter, setting spam_dupe_filter. On by default. */
export function SpamFilterAdmin({ me }: { me: Me }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const editable = can(me, 'manage_blocklist')
  useEffect(() => {
    if (!editable) return
    req<{ spam_dupe_filter?: boolean }>('GET', '/admin/settings').then((s) => setOn(s.spam_dupe_filter !== false)).catch((e: Error) => setError(e.message))
  }, [editable])
  const save = async (next: boolean) => {
    setError(null)
    setOn(next)
    try { await req('PATCH', '/admin/settings', { spam_dupe_filter: next }) } catch (e) { setOn(!next); setError(e instanceof Error ? e.message : 'Could not save') }
  }
  // Not rendered at all without manage_blocklist (the server checks the same permission for this setting).
  if (!editable) return null
  return (
    <section className="admin-panel settings-section" data-testid="admin-spam-filter">
      <h3>Repeat filter</h3>
      <p className="muted-text">
        Stops people from posting the same thing over and over. A message of 20 or more characters that is a near copy of
        one of the sender's last 5 messages from the past 2 minutes is refused with a friendly "try saying something new".
        Short replies like "lol" or "ok" are never blocked, and staff are exempt. Nothing is stored beyond a short-lived
        fingerprint in server memory.
      </p>
      {on !== null && (
        <label className="toggle-row">
          <input type="checkbox" checked={on} data-testid="admin-spam-filter-toggle" onChange={(e) => void save(e.target.checked)} />
          <span>{on ? 'On: repeated messages are refused' : 'Off: repeats are allowed (the send rate limit still applies)'}</span>
        </label>
      )}
      {error && <div className="form-error" role="alert">{error}</div>}
    </section>
  )
}
