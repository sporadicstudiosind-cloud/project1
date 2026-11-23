import { useState, type FormEvent } from 'react'
import { actions } from '../actions'
import { errorMessage } from '../api'
import { takeBanNotice } from '../modstate'

export function AuthPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  // Shows "This account has been banned" when a banned session was logged out locally.
  const [error, setError] = useState<string | null>(() => takeBanNotice())
  const [busy, setBusy] = useState(false)
  const isRegister = mode === 'register'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (isRegister) await actions.register(username.trim(), password, displayName.trim() || undefined)
      else await actions.login(username.trim(), password)
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  const toggle = () => {
    setMode(isRegister ? 'login' : 'register')
    setError(null)
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="brand-mark brand-lg">S</div>
          <h1>SillyChat</h1>
        </div>
        <p className="muted-text auth-sub">
          {isRegister ? 'Create an account to start chatting.' : 'Welcome back. Log in to continue.'}
        </p>
        <form onSubmit={submit} className="auth-form">
          <label className="field">
            <span className="label">Username</span>
            <input
              className="input"
              data-testid="auth-username"
              autoComplete="username"
              autoFocus
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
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
          <label className="field">
            <span className="label">Password</span>
            <input
              className="input"
              type="password"
              data-testid="auth-password"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {isRegister && (
            <p className="muted-text moderation-notice" data-testid="moderation-notice">
              Messages are scanned by automated AI moderation and may be reviewed by administrators.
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
        </form>
        <button className="link-btn auth-toggle" type="button" data-testid="auth-toggle" onClick={toggle}>
          {isRegister ? 'Already have an account? Log in' : 'New here? Create an account'}
        </button>
      </div>
    </div>
  )
}
