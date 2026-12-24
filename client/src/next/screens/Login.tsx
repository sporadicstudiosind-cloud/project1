import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react'
import { Avatar, Button, Icon, Input } from '../../ds'
import { actions } from '../../actions'
import { api, ApiError, errorMessage } from '../../api'
import { useResolvedTheme } from '../../theme'
import { setLook } from '../../components/settings/appearance'
import type { PublicNotice } from '../../announce'
import { takeBanNotice } from '../../modstate'
import { useServerMeta } from '../../components/shell/meta'
import { fetchPublicNotice, readCachedNotice } from '../../components/shell/publicNotice'
import { RichText } from '../../components/announce/richText'
import { PrivacyLink, TermsLink } from '../../components/legal'
import '../../components/announce/announce.css'
import { fetchGroupPreview, savedGroup, type GroupPreview } from '../../groupInvite'
import { fetchInviter, savedRef, type Inviter } from '../../invite'
import { Logo } from './Logo'
import './screens.css'

type Mode = 'login' | 'register'
type Field = 'handle' | 'password' | 'invite'

const PASSWORD_MIN = 8
const INVITE_MAX = 64
const HANDLE_RE = /^[A-Za-z0-9_]{3,24}$/
/** Colours to start with: they paint the page and the new account's picture. */
const COLORS: [string, string][] = [['#d61f5e', 'Pink'], ['#c2540a', 'Orange'], ['#15803d', 'Green'], ['#0e7490', 'Teal'], ['#1d6fe0', 'Blue'], ['#6d3df0', 'Violet']]
/** "Zoë & Max" -> "zoe_max": a handle to start from, so most people never have to think of one. */
const handleFrom = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20)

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
  const scheme = useResolvedTheme()
  const [bad, setBad] = useState<Partial<Record<Field, string>>>({})
  const [ownHandle, setOwnHandle] = useState(false) // typed by hand: stop following the name
  const [color, setColor] = useState<string | null>(null)
  const [free, setFree] = useState<{ name: string; ok: boolean; suggestion: string | null } | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchPublicNotice().then((n) => { if (!cancelled && n) setNotice(n) }).catch(() => { /* keep cached */ })
    return () => { cancelled = true }
  }, [])

  const closed = meta.registrationMode === 'closed'
  const inviteOnly = meta.registrationMode === 'invite'
  const isRegister = mode === 'register' && !closed

  // Is the handle free? Asked once typing pauses; the sign-up itself still decides.
  const handle = username.trim()
  const asked = useRef('')
  useEffect(() => {
    if (!isRegister || !HANDLE_RE.test(handle)) return
    const t = window.setTimeout(() => {
      asked.current = handle
      api.handleFree(handle).then((r) => {
        if (asked.current !== handle || r.free === null) return
        // Their name's handle is taken and they have not touched it: quietly take the free one next to it.
        if (!r.free && !ownHandle && r.suggestion) { setUsername(r.suggestion); return }
        setFree({ name: handle, ok: r.free, suggestion: r.suggestion })
      }, () => undefined)
    }, 400)
    return () => window.clearTimeout(t)
  }, [handle, isRegister, ownHandle])
  const known = free?.name === handle ? free : null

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
  const submitRegister = (e: FormEvent) => {
    e.preventDefault()
    const next: typeof bad = {}
    if (!HANDLE_RE.test(handle)) next.handle = '3 to 24 letters, digits or underscores.'
    else if (known && !known.ok) next.handle = 'That one is taken.'
    if (password.length < PASSWORD_MIN) next.password = `At least ${PASSWORD_MIN} characters.`
    if (inviteOnly && !inviteCode.trim()) next.invite = 'You need a code to join. Ask whoever runs this site.'
    setBad(next)
    const first = (['handle', 'password', 'invite'] as const).find((k) => next[k])
    if (first) { document.getElementById(`su-${first}`)?.focus(); return }
    void run(() => actions.register(handle, password, displayName.trim() || undefined, inviteOnly ? inviteCode.trim() : undefined, color ?? undefined))
  }
  const typeName = (v: string) => { setDisplayName(v); if (!ownHandle) { const h = handleFrom(v); setUsername(h.length && h.length < 3 ? `${h}_${10 + (v.length * 7) % 89}` : h) } }
  const typeHandle = (v: string) => { setOwnHandle(v !== ''); setUsername(v.replace(/^@/, '').replace(/\s+/g, '_')); setBad((x) => ({ ...x, handle: undefined })) }
  const pickColor = (c: string) => { setColor(c); setLook({ accent: c }) } // the app opens in it; this page takes it from --own

  const toggle = () => { setMode(isRegister ? 'login' : 'register'); setError(null); setBad({}) }
  const onPasswordKey = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState('CapsLock'))

  const subtitle = isRegister ? 'Pick a name and you are in.' : closed ? 'Log in to continue.' : 'Welcome back. Log in to continue.'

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
      <Input id="su-password" type={showPassword ? 'text' : 'password'} data-testid="auth-password" label="Password"
        autoComplete={isRegister ? 'new-password' : 'current-password'} required={!isRegister}
        value={password} onChange={(e) => { setPassword(e.target.value); setBad((x) => ({ ...x, password: undefined })) }} onKeyDown={onPasswordKey} onKeyUp={onPasswordKey} onBlur={() => setCapsLock(false)}
        error={isRegister ? bad.password : undefined} hint={isRegister ? (password.length >= PASSWORD_MIN ? 'Looks good.' : password ? `${PASSWORD_MIN - password.length} more to go.` : `At least ${PASSWORD_MIN} characters.`) : undefined} />
      <button type="button" className="sc-reveal" data-testid="auth-password-toggle" aria-pressed={showPassword}
        aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}>
        <Icon name={showPassword ? 'eye' : 'lock'} size={18} />
      </button>
      {capsLock && <span className="sc-caps" role="status" data-testid="auth-capslock">Caps Lock is on.</span>}
    </div>
  )

  const signUp = (
    <form onSubmit={submitRegister} className="sc-form" data-testid="auth-register-form" noValidate>
      <div className="sc-you">
        <Avatar size="lg" name={displayName.trim() || handle || '?'} color={color ?? '#1d6fe0'} />
        <div className="sc-you-name"><Input label="Your name" data-testid="auth-displayname" placeholder="What friends call you" autoComplete="nickname" maxLength={40} autoFocus value={displayName} onChange={(e) => typeName(e.target.value)} /></div>
      </div>
      <div className="sc-colors" role="radiogroup" aria-label="Your color">
        {COLORS.map(([c, name]) => (
          <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={name} title={name} style={{ '--sw': c } as CSSProperties} data-testid={`auth-color-${name.toLowerCase()}`} onClick={() => pickColor(c)} />
        ))}
      </div>
      <div className="sc-at">
        <Input id="su-handle" label="Username" data-testid="auth-username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={24} value={username} onChange={(e) => typeHandle(e.target.value)}
          error={bad.handle ?? (known && !known.ok ? 'That one is taken.' : undefined)} hint={known?.ok ? 'It is yours.' : 'How people find you. Letters, digits and underscores.'} />
        <i aria-hidden="true">@</i>
        {known?.ok && <span className="sc-ok" data-testid="auth-handle-free"><Icon name="check" size={18} /></span>}
        {known && !known.ok && known.suggestion && <button type="button" className="sc-suggest" data-testid="auth-handle-suggest" onClick={() => { setUsername(known.suggestion!); setBad((x) => ({ ...x, handle: undefined })) }}>Use @{known.suggestion}</button>}
      </div>
      {passwordInput}
      {inviteOnly && <Input id="su-invite" label="Invite code" data-testid="auth-invite" autoComplete="off" spellCheck={false} maxLength={INVITE_MAX} value={inviteCode} onChange={(e) => { setInviteCode(e.target.value); setBad((x) => ({ ...x, invite: undefined })) }} error={bad.invite} />}
      {errorBox}
      <Button type="submit" size="lg" data-testid="auth-submit" loading={busy}>{busy ? 'Setting you up...' : 'Create account'}</Button>
      <p className="sc-note sc-terms" data-testid="auth-terms-note">
        By signing up, you confirm you're 13 or older and agree to the <TermsLink testId="auth-terms-link" /> and <PrivacyLink testId="auth-privacy-link">Privacy Policy</PrivacyLink>.{' '}
        <span data-testid="moderation-notice">Messages are scanned by automated AI moderation and may be reviewed by administrators.</span>
      </p>
    </form>
  )

  return (
    <div className={`sc-screen ds-root sc-login${isRegister && color ? ' is-tinted' : ''}`} data-scheme={scheme === 'dark' ? 'dark' : undefined} style={isRegister && color ? { '--own': color } as CSSProperties : undefined}>
      <div className="ds-blobs" aria-hidden="true"><span className="ds-blob ds-blob--1" /><span className="ds-blob ds-blob--2" /><span className="ds-blob ds-blob--3" /></div>
      <div className={`sc-card ds-glass sc-login-card${isRegister ? ' is-signup' : ''}`}>
        <div className="sc-brand">
          <Logo size={isRegister ? 48 : 72} className="sc-logo-float" title={meta.appName} />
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
        {isRegister ? signUp : (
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

export default Login
