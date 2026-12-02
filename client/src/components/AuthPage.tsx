import { PrivacyLink } from './PrivacyPolicy'
import { TermsLink } from './TermsOfService'
import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { ApiError, errorMessage } from '../api'
import type { PublicNotice } from '../announce'
import { takeBanNotice } from '../modstate'
import { useServerMeta } from './shell/meta'
import { fetchPublicNotice, readCachedNotice } from './shell/publicNotice'
import { RichText } from './announce/richText'
import './announce/announce.css'
import './shell/shell.css'

type Mode = 'login' | 'register'

const PASSWORD_MIN = 8
const INVITE_MAX = 64

/** `?invite=<code>` in the address opens registration with the code filled in. */
function inviteFromLink(): string {
  try {
    return (new URLSearchParams(window.location.search).get('invite') ?? '').trim().slice(0, INVITE_MAX)
  } catch {
    return ''
  }
}

export function AuthPage() {
  const meta = useServerMeta()
  const [linkedInvite] = useState(inviteFromLink)
  const [mode, setMode] = useState<Mode>(() => (linkedInvite ? 'register' : 'login'))
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [inviteCode, setInviteCode] = useState(linkedInvite)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  // Shows "This account has been banned" when a banned session was logged out locally.
  const [error, setError] = useState<string | null>(() => takeBanNotice())
  const [busy, setBusy] = useState(false)
  // ---- login notice ---- the fetched notice, or the cached one until the fetch answers (or if it fails).
  const [notice, setNotice] = useState<PublicNotice | null>(() => readCachedNotice())
  // Set when a sign-in or sign-up request fails with 500/503: the notice then shows prominently.
  const [outage, setOutage] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetchPublicNotice()
      .then((n) => {
        if (!cancelled && n) setNotice(n)
      })
      .catch(() => {
        // Keep the cached notice (if any).
      })
    return () => {
      cancelled = true
    }
  }, [])

  const closed = meta.registrationMode === 'closed'
  // Registration can be closed by the admin; then the form is login only.
  const isRegister = mode === 'register' && !closed
  const inviteOnly = meta.registrationMode === 'invite'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    setOutage(false)
    try {
      if (isRegister) {
        await actions.register(
          username.trim(),
          password,
          displayName.trim() || undefined,
          inviteOnly && inviteCode.trim() ? inviteCode.trim() : undefined,
        )
      } else {
        await actions.login(username.trim(), password)
      }
    } catch (err) {
      setError(errorMessage(err))
      setOutage(err instanceof ApiError && (err.status === 500 || err.status === 503))
      setBusy(false)
    }
  }

  const toggle = () => {
    setMode(isRegister ? 'login' : 'register')
    setError(null)
  }

  const onPasswordKey = (e: KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(e.getModifierState('CapsLock'))
  }

  const subtitle = isRegister
    ? 'Create an account to start chatting.'
    : closed
      ? 'Log in to continue.'
      : 'Welcome back. Log in to continue.'

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="brand-mark brand-lg" aria-hidden="true">
            {meta.appName.charAt(0).toUpperCase()}
          </div>
          <h1>{meta.appName}</h1>
        </div>

        {notice?.on && notice.text && (
          <div
            className={`announce-login-notice${outage ? ' prominent' : ''}`}
            role={outage ? 'alert' : 'status'}
            data-testid="auth-public-notice"
          >
            <RichText text={notice.text} />
          </div>
        )}

        {meta.maintenance.on && (
          <div className="auth-notice warn" role="status" data-testid="auth-maintenance">
            <strong>Maintenance in progress.</strong> {meta.maintenance.message || 'Please try again shortly.'}{' '}
            Administrators can still log in.
          </div>
        )}

        <p className="muted-text auth-sub">{subtitle}</p>

        <form onSubmit={submit} className="auth-form">
          <label className="field">
            <span className="label">Username</span>
            <input
              className="input"
              data-testid="auth-username"
              autoComplete="username"
              autoFocus
              required
              aria-describedby={isRegister ? 'auth-username-hint' : undefined}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            {isRegister && (
              <span className="auth-field-hint" id="auth-username-hint">
                3 to 24 letters, digits or underscores.
              </span>
            )}
          </label>

          {isRegister && (
            <label className="field">
              <span className="label">Display name</span>
              <input
                className="input"
                data-testid="auth-displayname"
                autoComplete="nickname"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
          )}

          {isRegister && inviteOnly && (
            <label className="field">
              <span className="label">Invite code</span>
              <input
                className="input"
                data-testid="auth-invite"
                autoComplete="off"
                spellCheck={false}
                maxLength={INVITE_MAX}
                aria-describedby="auth-invite-hint"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
              />
              <span className="auth-field-hint" id="auth-invite-hint">
                Registration is by invite only. Ask an administrator for a code.
              </span>
            </label>
          )}

          <label className="field">
            <span className="label">Password</span>
            <span className="auth-password-row">
              <input
                className="input"
                type={showPassword ? 'text' : 'password'}
                data-testid="auth-password"
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                required
                minLength={isRegister ? PASSWORD_MIN : undefined}
                aria-describedby={isRegister ? 'auth-password-hint' : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={onPasswordKey}
                onKeyUp={onPasswordKey}
                onBlur={() => setCapsLock(false)}
              />
              <button
                type="button"
                className="auth-reveal"
                data-testid="auth-password-toggle"
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </span>
            {isRegister && (
              <span className="auth-field-hint" id="auth-password-hint">
                At least {PASSWORD_MIN} characters.
              </span>
            )}
            {capsLock && (
              <span className="auth-hint-warn" role="status" data-testid="auth-capslock">
                Caps Lock is on.
              </span>
            )}
          </label>

          {isRegister && (
            <p className="muted-text moderation-notice" data-testid="moderation-notice">
              Messages are scanned by automated AI moderation and may be reviewed by administrators.{' '}
              <PrivacyLink />
            </p>
          )}

          {closed && (
            <p className="auth-notice" data-testid="auth-closed" role="status">
              New registrations are closed on this server. Log in with an existing account.
            </p>
          )}

          {error && (
            <div className="form-error" data-testid="auth-error" role="alert">
              {error}
            </div>
          )}

          <button className="btn primary block" type="submit" data-testid="auth-submit" disabled={busy}>
            {busy ? 'Please wait...' : isRegister ? 'Create account' : 'Log in'}
          </button>

          {isRegister && (
            <p className="muted-text auth-terms" data-testid="auth-terms-note">
              By signing up, you confirm you're 13 or older and agree to the{' '}
              <TermsLink testId="auth-terms-link" /> and <PrivacyLink testId="auth-privacy-link">Privacy Policy</PrivacyLink>.
            </p>
          )}
        </form>

        {!closed && (
          <button className="link-btn auth-toggle" type="button" data-testid="auth-toggle" onClick={toggle}>
            {isRegister ? 'Already have an account? Log in' : 'New here? Create an account'}
          </button>
        )}
      </div>
    </div>
  )
}
