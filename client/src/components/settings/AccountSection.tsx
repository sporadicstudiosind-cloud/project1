import { useState, type FormEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import type { Me } from '../../types'
import { confirmDialog, toast } from '../../ui'
import { Icon } from '../Icon'

export const MIN_PASSWORD = 8

export interface PasswordStrength {
  /** 0 = nothing typed, 1 = too short, 2..5 = weak..strong. */
  score: 0 | 1 | 2 | 3 | 4 | 5
  label: string
}

/** Rough strength hint: length plus character variety. Not a security guarantee; the server enforces the minimum. */
export function passwordStrength(pw: string): PasswordStrength {
  if (!pw) return { score: 0, label: '' }
  if (pw.length < MIN_PASSWORD) return { score: 1, label: 'Too short' }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length
  const points = (pw.length >= 12 ? 1 : 0) + (classes >= 2 ? 1 : 0) + (classes >= 3 ? 1 : 0)
  const score = (2 + points) as 2 | 3 | 4 | 5
  const label = { 2: 'Weak', 3: 'Fair', 4: 'Good', 5: 'Strong' }[score]
  return { score, label }
}

function PasswordForm() {
  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const strength = passwordStrength(newPw)
  const mismatch = confirmPw.length > 0 && newPw !== confirmPw
  const canSubmit = !!currentPw && newPw.length >= MIN_PASSWORD && newPw === confirmPw && !saving

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    setSaving(true)
    setError(null)
    try {
      await api.changePassword(currentPw, newPw)
      setCurrentPw('')
      setNewPw('')
      setConfirmPw('')
      toast.success('Password changed')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="stack" onSubmit={submit} data-testid="settings-password-form">
      <label className="field">
        <span className="label">Current password</span>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={currentPw}
          onChange={(e) => setCurrentPw(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="label">New password</span>
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD}
          aria-describedby="settings-new-password-hint"
          value={newPw}
          onChange={(e) => setNewPw(e.target.value)}
        />
      </label>
      <div className="strength" id="settings-new-password-hint" data-testid="password-strength">
        <div className="strength-track" aria-hidden="true">
          <div className={`strength-bar s${strength.score}`} style={{ width: `${(strength.score / 5) * 100}%` }} />
        </div>
        <span className="field-hint">
          {strength.label ? `${strength.label}. ` : ''}At least {MIN_PASSWORD} characters. Mixing letters, numbers and
          symbols makes it stronger.
        </span>
      </div>
      <label className="field">
        <span className="label">Confirm new password</span>
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          aria-invalid={mismatch || undefined}
          value={confirmPw}
          onChange={(e) => setConfirmPw(e.target.value)}
        />
      </label>
      {mismatch && <div className="form-error">Passwords do not match.</div>}
      {error && <div className="form-error">{error}</div>}
      <div className="modal-foot">
        <button className="btn" type="submit" data-testid="settings-change-password" disabled={!canSubmit}>
          Change password
        </button>
      </div>
    </form>
  )
}

function DeleteAccount({ me, onClose }: { me: Me; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const typedOk = typed.trim().replace(/^@/, '') === me.username
  const canDelete = typedOk && !!password && !busy

  const remove = async () => {
    if (!canDelete) return
    const ok = await confirmDialog({
      title: 'Delete your account?',
      body: 'Your account and everything tied to it will be deleted. This cannot be undone.',
      confirmLabel: 'Delete account',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError(null)
    try {
      await api.deleteAccount(password)
      actions.clearSession()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="stack-tight" data-testid="settings-delete-account">
      <p className="field-hint">
        Deleting your account removes it permanently. To continue, type your username and enter your password.
      </p>
      <label className="field">
        <span className="label">Type @{me.username} to confirm</span>
        <input
          className="input"
          data-testid="settings-delete-confirm"
          autoComplete="off"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="label">Password</span>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          data-testid="settings-delete-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {error && <div className="form-error">{error}</div>}
      <div>
        <button type="button" className="btn danger" data-testid="settings-delete-account-button" disabled={!canDelete} onClick={() => void remove()}>
          Delete account
        </button>
      </div>
    </div>
  )
}

export function AccountSection({ me, onClose }: { me: Me; onClose: () => void }) {
  const [loggingOut, setLoggingOut] = useState(false)

  const logout = async () => {
    setLoggingOut(true)
    await actions.logout()
    onClose()
  }

  return (
    <div className="settings-section-body">
      <h3 className="settings-h">Account</h3>

      <div className="settings-block">
        <span className="label">Username</span>
        <div className="readonly-value" data-testid="settings-username">
          @{me.username}
        </div>
        <span className="field-hint">Usernames cannot be changed.</span>
      </div>

      <div className="settings-block">
        <h4 className="settings-h2">Change password</h4>
        <PasswordForm />
      </div>

      <div className="settings-block">
        <h4 className="settings-h2">Log out</h4>
        <p className="muted-text">Sign out of SillyChat on this device.</p>
        <div>
          <button type="button" className="btn" data-testid="logout-button" disabled={loggingOut} onClick={() => void logout()}>
            <Icon name="logout" size={16} />
            Log out
          </button>
        </div>
      </div>

      <div className="settings-block danger-zone">
        <h4 className="settings-h2">Delete account</h4>
        <DeleteAccount me={me} onClose={onClose} />
      </div>
    </div>
  )
}
