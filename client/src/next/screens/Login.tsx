import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Avatar, Bubble, Button, Icon, Input } from '../../ds'
import { actions } from '../../actions'
import { ApiError, errorMessage } from '../../api'
import type { PublicNotice } from '../../announce'
import { takeBanNotice } from '../../modstate'
import { useServerMeta } from '../../components/shell/meta'
import { fetchPublicNotice, readCachedNotice } from '../../components/shell/publicNotice'
import { RichText } from '../../components/announce/richText'
import { PrivacyLink } from '../../components/PrivacyPolicy'
import { TermsLink } from '../../components/TermsOfService'
import '../../components/announce/announce.css'
import { fetchGroupPreview, savedGroup, type GroupPreview } from '../../groupInvite'
import { fetchInviter, savedRef, type Inviter } from '../../invite'
import { Logo } from './Logo'
import './screens.css'

type Mode = 'login' | 'register'
type Step = 'name' | 'handle' | 'password' | 'invite' | 'confirm'

const PASSWORD_MIN = 8
const INVITE_MAX = 64
const HANDLE_RE = /^[A-Za-z0-9_]{3,24}$/

function inviteFromLink(): string {
  try { return (new URLSearchParams(window.location.search).get('invite') ?? '').trim().slice(0, INVITE_MAX) } catch { return '' }
}

export function Login() {
  const meta = useServerMeta()
  const [linkedInvite] = useState(inviteFromLink)
  const [mode, setMode] = useState<Mode>(() => (linkedInvite || savedRef() || savedGroup() ? 'register' : 'login'))
  const [inviter, setInviter] = useState<Inviter | null>(null)
  useEffect(() => { let on = true; void fetchInviter().then((i) => { if (on) setInviter(i) }); return () => { on = false } }, [])
  const [group, setGroup] = useState<GroupPreview | null>(null)
  useEffect(() => { let on = true; fetchGroupPreview().then((g) => { if (on) setGroup(g) }, () => undefined); return () => { on = false } }, [])
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [inviteCode, setInviteCode] = useState(linkedInvite)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const [error, setError] = useState<string | null>(() => takeBanNotice())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<PublicNotice | null>(() => readCachedNotice())
  const [outage, setOutage] = useState(false)
  const [step, setStep] = useState<Step>('name')
  const [stepError, setStepError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchPublicNotice().then((n) => { if (!cancelled && n) setNotice(n) }).catch(() => { /* keep cached */ })
    return () => { cancelled = true }
  }, [])

  const closed = meta.registrationMode === 'closed'
  const inviteOnly = meta.registrationMode === 'invite'
  const isRegister = mode === 'register' && !closed
  const steps: Step[] = inviteOnly ? ['name', 'handle', 'password', 'invite', 'confirm'] : ['name', 'handle', 'password', 'confirm']

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(null); setOutage(false)
    try { await fn() } catch (err) {
      setError(errorMessage(err))
      setOutage(err instanceof ApiError && (err.status === 500 || err.status === 503))
      setBusy(false)
    }
  }

  const submitLogin = (e: FormEvent) => { e.preventDefault(); void run(() => actions.login(username.trim(), password)) }
  const submitRegister = () => void run(() => actions.register(
    username.trim(), password, displayName.trim() || undefined, inviteOnly && inviteCode.trim() ? inviteCode.trim() : undefined))

  const toggle = () => { setMode(isRegister ? 'login' : 'register'); setError(null); setStepError(null); setStep('name') }
  const onPasswordKey = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState('CapsLock'))

  const validate = (s: Step): string | null => {
    if (s === 'handle' && !HANDLE_RE.test(username.trim())) return '3 to 24 letters, digits or underscores.'
    if (s === 'password' && password.length < PASSWORD_MIN) return `At least ${PASSWORD_MIN} characters.`
    if (s === 'invite' && !inviteCode.trim()) return 'Registration is by invite only. Ask an administrator for a code.'
    return null
  }
  const advance = () => {
    const bad = validate(step)
    if (bad) { setStepError(bad); return }
    setStepError(null); setError(null)
    const next = steps[steps.indexOf(step) + 1]
    if (next) setStep(next)
  }
  const goto = (s: Step) => { setStepError(null); setStep(s) }

  const subtitle = isRegister ? 'Create an account to start chatting.' : closed ? 'Log in to continue.' : 'Welcome back. Log in to continue.'

  const banners = (
    <>
      {notice?.on && notice.text && (
        <div className={`announce-login-notice${outage ? ' prominent' : ''}`} role={outage ? 'alert' : 'status'} data-testid="auth-public-notice"><RichText text={notice.text} /></div>
      )}
      {meta.maintenance.on && (
        <div className="sc-note sc-note--warn" role="status" data-testid="auth-maintenance">
          <strong>Maintenance in progress.</strong> {meta.maintenance.message || 'Please try again shortly.'} Administrators can still log in.
        </div>
      )}
    </>
  )

  const errorBox = error && <div className="sc-error" data-testid="auth-error" role="alert">{error}</div>

  const passwordInput = (
    <div className="sc-pw">
      <Input type={showPassword ? 'text' : 'password'} data-testid="auth-password" aria-label="Password" placeholder="Password"
        autoComplete={isRegister ? 'new-password' : 'current-password'} required minLength={isRegister ? PASSWORD_MIN : undefined}
        value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={onPasswordKey} onKeyUp={onPasswordKey} onBlur={() => setCapsLock(false)}
        error={isRegister ? stepError ?? undefined : undefined} hint={isRegister && !stepError ? `At least ${PASSWORD_MIN} characters.` : undefined} />
      <button type="button" className="sc-reveal" data-testid="auth-password-toggle" aria-pressed={showPassword}
        aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}>
        <Icon name={showPassword ? 'eye' : 'lock'} size={18} />
      </button>
      {capsLock && <span className="sc-caps" role="status" data-testid="auth-capslock">Caps Lock is on.</span>}
    </div>
  )

  const chat = <RegisterChat {...{ step, steps, username, setUsername, displayName, setDisplayName, inviteCode, setInviteCode, password, passwordInput,
    advance, goto, stepError, busy, submitRegister, errorBox }} />

  return (
    <div className="sc-screen ds-root sc-login">
      <div className="ds-blobs" aria-hidden="true"><span className="ds-blob ds-blob--1" /><span className="ds-blob ds-blob--2" /><span className="ds-blob ds-blob--3" /></div>
      <div className="sc-card ds-glass sc-login-card">
        <div className="sc-brand">
          <Logo size={72} className="sc-logo-float" title={meta.appName} />
          <h1 className="sc-h1">{meta.appName}</h1>
          <p className="sc-sub">{subtitle}</p>
        </div>
        {group && (
          <div className="sc-inviter" data-testid="auth-group"><span>{isRegister ? 'Sign up' : 'Log in'} to join <b>{group.name}</b> ({group.members} {group.members === 1 ? 'person' : 'people'})</span></div>
        )}
        {inviter && isRegister && (
          <div className="sc-inviter" data-testid="auth-inviter">
            <Avatar size="sm" name={inviter.displayName} src={inviter.avatarUrl ?? undefined} color={inviter.avatarColor} />
            <span><b>{inviter.displayName}</b> invited you</span>
          </div>
        )}
        {banners}
        {isRegister ? chat : (
          <form onSubmit={submitLogin} className="sc-form">
            <Input label="Username" data-testid="auth-username" autoComplete="username" autoFocus required value={username} onChange={(e) => setUsername(e.target.value)} />
            {passwordInput}
            {closed && <p className="sc-note" data-testid="auth-closed" role="status">New registrations are closed on this server. Log in with an existing account.</p>}
            {errorBox}
            <Button type="submit" size="lg" data-testid="auth-submit" loading={busy}>{busy ? 'Please wait...' : 'Log in'}</Button>
          </form>
        )}
        {!closed && (
          <button className="sc-link" type="button" data-testid="auth-toggle" onClick={toggle}>
            {isRegister ? 'Already have an account? Log in' : 'New here? Create an account'}
          </button>
        )}
      </div>
    </div>
  )
}

interface ChatProps {
  step: Step; steps: Step[]
  username: string; setUsername: (v: string) => void
  displayName: string; setDisplayName: (v: string) => void
  inviteCode: string; setInviteCode: (v: string) => void
  password: string; passwordInput: React.ReactNode
  advance: () => void; goto: (s: Step) => void
  stepError: string | null; busy: boolean; submitRegister: () => void; errorBox: React.ReactNode
}

const PROMPTS: Record<Step, string> = {
  name: 'Hi there! I\'m SillyChat. What should we call you?',
  handle: 'Lovely. Now pick a handle: your @username.',
  password: 'Ooh, good one. Now a secret password, just between us.',
  invite: 'Last thing: this party is invite only. Got a code?',
  confirm: 'All set! Ready to hop in?',
}

function RegisterChat(p: ChatProps) {
  const idx = p.steps.indexOf(p.step)
  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [p.step, p.stepError])

  const answer = (s: Step): string => s === 'name' ? (p.displayName.trim() || '(skipped)')
    : s === 'handle' ? `@${p.username.trim()}` : s === 'password' ? '•'.repeat(Math.min(p.password.length, 12))
    : s === 'invite' ? p.inviteCode.trim() : ''

  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); p.advance() } }
  const last = p.step === 'confirm'

  return (
    <div className="sc-chat" data-testid="auth-register-chat">
      <div className="sc-chat-log" aria-live="polite">
        {p.steps.slice(0, idx + 1).map((s, i) => (
          <div key={s} className="sc-chat-pair">
            <Bubble from="them">{PROMPTS[s]}</Bubble>
            {i < idx && s !== 'confirm' && (
              <button type="button" className="sc-edit" onClick={() => p.goto(s)} aria-label={`Change ${s}`}><Bubble from="me">{answer(s)}</Bubble></button>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {!last && (
        <div className="sc-reply">
          {p.step === 'name' && <Input data-testid="auth-displayname" aria-label="Display name" placeholder="Your name (optional)" autoComplete="nickname" autoFocus
            value={p.displayName} onChange={(e) => p.setDisplayName(e.target.value)} onKeyDown={onEnter} />}
          {p.step === 'handle' && <Input data-testid="auth-username" aria-label="Username" placeholder="username" autoComplete="username" autoFocus required
            value={p.username} onChange={(e) => p.setUsername(e.target.value)} onKeyDown={onEnter} error={p.stepError ?? undefined} hint={p.stepError ? undefined : '3 to 24 letters, digits or underscores.'} />}
          {p.step === 'password' && <div onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); p.advance() } }}>{p.passwordInput}</div>}
          {p.step === 'invite' && <Input data-testid="auth-invite" aria-label="Invite code" placeholder="Invite code" autoComplete="off" spellCheck={false} maxLength={INVITE_MAX} autoFocus
            value={p.inviteCode} onChange={(e) => p.setInviteCode(e.target.value)} onKeyDown={onEnter} error={p.stepError ?? undefined} hint={p.stepError ? undefined : 'Ask an administrator for a code.'} />}
          <Button size="md" data-testid="auth-next" onClick={p.advance} aria-label="Next"><Icon name="send" size={18} /></Button>
        </div>
      )}

      {last && (
        <div className="sc-confirm">
          <p className="sc-note" data-testid="moderation-notice">
            Messages are scanned by automated AI moderation and may be reviewed by administrators. <PrivacyLink />
          </p>
          {p.errorBox}
          <Button type="button" size="lg" data-testid="auth-submit" loading={p.busy} onClick={p.submitRegister}>{p.busy ? 'Please wait...' : 'Create account'}</Button>
          <p className="sc-note sc-terms" data-testid="auth-terms-note">
            By signing up, you confirm you're 13 or older and agree to the <TermsLink testId="auth-terms-link" /> and <PrivacyLink testId="auth-privacy-link">Privacy Policy</PrivacyLink>.
          </p>
        </div>
      )}
      {!last && p.errorBox}
    </div>
  )
}

export default Login
