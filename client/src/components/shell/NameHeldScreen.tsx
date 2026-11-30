import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../../api'
import { actions } from '../../actions'
import { store } from '../../store'
import { recordNotif } from '../../notifcenter'
import type { Me } from '../../types'
import './shell.css'

// ---- name holds ----
// Full-page notice for a name-held account (server name-holds.js): everyone else sees "Hidden user" and every action
// except renaming is refused. A rename that passes the check lifts the hold at once (the response carries nameHeld:
// false and the app opens normally). When staff also locked the name, they choose it: no form is offered.

const HANDLE_PATTERN = /^[a-zA-Z0-9_]{3,24}$/
const noted = new Set<number>()

export function NameHeldScreen({ me }: { me: Me }) {
  const [displayName, setDisplayName] = useState(me.displayName)
  const [username, setUsername] = useState(me.username)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const locked = !!me.nameLocked

  // One Notification Center entry per hold (per page load).
  useEffect(() => {
    if (noted.has(me.id)) return
    noted.add(me.id)
    recordNotif({
      kind: 'staff',
      title: 'Your account is hidden',
      body: locked ? 'Your name broke the rules. Staff will choose your name.' : 'Your name broke the rules. Change your name to continue.',
      group: 'name-held',
    })
  }, [me.id, locked])

  const name = displayName.trim()
  const handle = username.trim()
  const handleError = !HANDLE_PATTERN.test(handle) ? 'Use 3–24 letters, numbers or underscores.' : null
  const canSave = !locked && !!name && !handleError && !saving

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!canSave) return
    setSaving(true)
    setError(null)
    try {
      const patch: { displayName?: string; username?: string } = {}
      if (name !== me.displayName) patch.displayName = name
      if (handle !== me.username) patch.username = handle
      const { user } = await api.updateMe(patch)
      store.dispatch({ type: 'me', me: user })
      if (!user.nameHeld) void actions.refreshConversations().catch(() => {})
      else setError('That name is still not allowed. Pick a different name.')
    } catch (err) {
      const status = (err as { status?: number }).status
      setError(status === 409 ? 'That @handle is already taken. Pick another.' : err instanceof Error ? err.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="maint-screen" data-testid="name-held-screen">
      <div className="maint-card">
        <div className="brand-mark brand-lg" aria-hidden="true">
          !
        </div>
        <h1>Your account is hidden</h1>
        <p className="maint-message" role="status" data-testid="name-held-message">
          Your account is hidden because your name broke the rules. {locked ? 'Staff will choose your name.' : 'Change your name to continue.'}
        </p>
        {!locked && (
          <form className="stack name-held-form" onSubmit={save} data-testid="name-held-form">
            <label className="field">
              <span className="label">Display name</span>
              <input
                className="input"
                data-testid="name-held-displayname"
                maxLength={40}
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value)
                  setError(null)
                }}
              />
            </label>
            <label className="field">
              <span className="label">@handle</span>
              <input
                className="input"
                data-testid="name-held-username"
                maxLength={24}
                autoComplete="off"
                spellCheck={false}
                value={username}
                aria-invalid={!!handleError || undefined}
                onChange={(e) => {
                  setUsername(e.target.value)
                  setError(null)
                }}
              />
              {handleError && <span className="form-error">{handleError}</span>}
            </label>
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
            <button type="submit" className="btn primary" data-testid="name-held-save" disabled={!canSave}>
              {saving ? 'Checking...' : 'Change name'}
            </button>
          </form>
        )}
        <div className="maint-actions">
          <button type="button" className="btn ghost" onClick={() => void actions.logout()}>
            Log out
          </button>
        </div>
      </div>
    </div>
  )
}
