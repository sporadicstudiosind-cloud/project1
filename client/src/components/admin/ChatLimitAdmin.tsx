import { useEffect, useState } from 'react'
import { req } from '../../api'
import { can } from './access'
import type { Me } from '../../types'

/** The send speed limit in DMs and groups (setting chat_send_limit). Slow mode for one group is in that group's settings. */
export function ChatLimitAdmin({ me }: { me: Me }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const editable = can(me, 'manage_settings')
  useEffect(() => {
    if (!editable) return
    req<{ chat_send_limit?: boolean }>('GET', '/admin/settings').then((s) => setOn(s.chat_send_limit !== false)).catch((e: Error) => setError(e.message))
  }, [editable])
  const save = async (next: boolean) => {
    setError(null)
    setOn(next)
    try { await req('PATCH', '/admin/settings', { chat_send_limit: next }) } catch (e) { setOn(!next); setError(e instanceof Error ? e.message : 'Could not save') }
  }
  if (!editable) return null
  return (
    <section className="admin-panel settings-section" data-testid="admin-chat-limit">
      <h3>Speed limit in DMs and groups</h3>
      <p className="muted-text">When this is on, people can send 8 quick messages, then one every 1.5 seconds. Turn it off to let everyone type as fast as they like. Only a script sending several messages a second is still stopped. #general and the Suggestion box always keep the limit.</p>
      {on !== null && (
        <label className="toggle-row">
          <input type="checkbox" checked={on} data-testid="admin-chat-limit-toggle" onChange={(e) => void save(e.target.checked)} />
          <span>{on ? 'On' : 'Off'}</span>
        </label>
      )}
      {error && <div className="form-error" role="alert">{error}</div>}
    </section>
  )
}
