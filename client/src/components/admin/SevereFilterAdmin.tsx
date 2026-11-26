import { useEffect, useState } from 'react'
import { req } from '../../api'
import { can } from './access'
import type { Me } from '../../types'

/** Rules & filters: the built-in pre-send filter (slurs, threats, sexual content). On by default. */
export function SevereFilterAdmin({ me }: { me: Me }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const editable = can(me, 'manage_blocklist')
  useEffect(() => {
    req<{ severe_filter?: boolean }>('GET', '/admin/settings').then((s) => setOn(s.severe_filter !== false)).catch((e: Error) => setError(e.message))
  }, [])
  const save = async (next: boolean) => {
    setError(null)
    setOn(next)
    try { await req('PATCH', '/admin/settings', { severe_filter: next }) } catch (e) { setOn(!next); setError(e instanceof Error ? e.message : 'Could not save') }
  }
  return (
    <section className="admin-panel settings-section" data-testid="admin-severe-filter">
      <h3>Built-in filter</h3>
      <p className="muted-text">
        Blocks slurs, threats like "kill yourself" and explicit sexual content before a message is sent. It sees through
        common tricks (numbers for letters, spacing, stretched letters). The sender only sees a generic notice; the
        matched word is never stored or shown.
      </p>
      {on !== null && (
        <label className="toggle-row">
          <input type="checkbox" checked={on} disabled={!editable} data-testid="admin-severe-filter-toggle" onChange={(e) => void save(e.target.checked)} />
          <span>{on ? 'On: blocked before sending' : 'Off: only your blocklist and AI moderation apply'}</span>
        </label>
      )}
      {!editable && <p className="field-hint">Needs the "Manage blocklist" permission to change.</p>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </section>
  )
}
