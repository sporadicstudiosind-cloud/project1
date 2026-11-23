import { useEffect, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import type { Me } from '../types'

/** Settings row: turn read receipts on or off (PATCH /api/users/me {readReceipts}). */
export function ReadReceiptsSetting({ me }: { me: Me }) {
  const [enabled, setEnabled] = useState(me.readReceipts !== false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setEnabled(me.readReceipts !== false), [me.readReceipts])

  const toggle = async (next: boolean) => {
    setEnabled(next)
    setSaving(true)
    setError(null)
    try {
      const { user } = await api.updateMe({ readReceipts: next })
      actions.applyUser(user)
    } catch (err) {
      setEnabled(!next)
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="stack-tight receipt-setting">
      <label className="toggle-row">
        <input
          type="checkbox"
          data-testid="settings-read-receipts"
          checked={enabled}
          disabled={saving}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span>Read receipts</span>
      </label>
      <div className="field-hint">If turned off, you won't send or see read receipts.</div>
      {error && <div className="form-error">{error}</div>}
    </div>
  )
}
