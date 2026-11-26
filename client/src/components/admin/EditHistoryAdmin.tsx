import { useEffect, useState } from 'react'
import { req } from '../../api'
import type { Me } from '../../types'
import { isOwner } from './access'

// ---- chatfx ---- Safety: who may open a message's edit history. Self-contained (saves on change); owner only.
type Mode = 'everyone' | 'staff' | 'off'
const OPTIONS: { value: Mode; label: string }[] = [
  { value: 'everyone', label: 'Everyone in the chat' },
  { value: 'staff', label: 'Staff only' },
  { value: 'off', label: 'Off (authors still see their own)' },
]

export function EditHistoryAdmin({ me }: { me: Me }) {
  const [mode, setMode] = useState<Mode | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    req<{ edit_history_visibility?: Mode }>('GET', '/admin/settings')
      .then((s) => setMode(s.edit_history_visibility ?? 'everyone'))
      .catch((e: Error) => setError(e.message))
  }, [])

  const change = async (next: Mode) => {
    setError(null)
    setMsg(null)
    try {
      const s = await req<{ edit_history_visibility?: Mode }>('PATCH', '/admin/settings', { edit_history_visibility: next })
      setMode(s.edit_history_visibility ?? next)
      setMsg('Saved')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    }
  }

  if (mode === null && !error) return null
  return (
    <div className="stack" data-testid="admin-edit-history">
      <label className="field">
        <span>Who can see edit history</span>
        <select
          className="input"
          data-testid="edit-history-visibility"
          value={mode ?? 'everyone'}
          disabled={!isOwner(me) || mode === null}
          onChange={(e) => void change(e.target.value as Mode)}
        >
          {OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <span className="help-text">Earlier versions of edited messages. Staff can always clear a message&rsquo;s history.</span>
      </label>
      {msg && <div className="notice-ok" role="status">{msg}</div>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </div>
  )
}
