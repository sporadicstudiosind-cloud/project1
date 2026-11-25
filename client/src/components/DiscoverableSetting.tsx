import { useEffect, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import type { Me } from '../types'

/** Settings → Privacy: public profile (shown in Discover and people search) or hidden. */
export function DiscoverableSetting({ me }: { me: Me }) {
  const [on, setOn] = useState(me.discoverable !== false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setOn(me.discoverable !== false), [me.discoverable])

  const toggle = async (next: boolean) => {
    setOn(next)
    setSaving(true)
    setError(null)
    try {
      const { user } = await api.updateMe({ discoverable: next })
      actions.applyUser(user)
    } catch (err) {
      setOn(!next)
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="stack-tight">
      <label className="toggle-row">
        <input
          type="checkbox"
          data-testid="settings-discoverable"
          checked={on}
          disabled={saving}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span>Public profile</span>
      </label>
      <div className="field-hint">
        When on, anyone can find you in Discover and people search. When off, only people you already share a
        chat with (and site staff) can see your profile.
      </div>
      {error && <div className="form-error">{error}</div>}
    </div>
  )
}
