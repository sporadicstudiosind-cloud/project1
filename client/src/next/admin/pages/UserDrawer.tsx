import { useEffect, useState, type ReactNode } from 'react'
import { Avatar, Button, Icon, Input, Sheet, Switch, TextArea } from '../../../ds'
import { adminApi, adminUx2Api, type AdminUserPatch } from '../../../adminApi'
import { ApiError, req } from '../../../api'
import { assignableRoles, can, hierarchyReason, ROLE_LABEL, useSafety } from '../../../components/admin/access'
import { DeviceBan } from '../../../components/admin/DeviceBan'
import { GeneralReset } from '../../../components/admin/GeneralReset'
import { NameHoldSection } from '../../../components/admin/NameHolds'
import { UserCustomRoles } from '../../../components/admin/UserCustomRoles'
import { AdminThemeGrants } from '../../../components/admin/AdminThemeGrants'
import { AdminUserStats } from '../../../components/admin/AdminUserStats'
import { NotesSection } from '../../../components/admin/ux2/DrawerSections'
import { CustomRoleBadges } from '../../../components/roles/CustomRoleBadges'
import { VerifiedTick } from '../../../components/VerifiedTick'
import { requestViewAs } from '../../../viewAs'
import type { AdminUser, Me, UserRole } from '../../../types'
import { PowerButtons } from './Powers'
import { ownerApi, xApi, type ImpersonateSnapshot, type Loan, type LimitMode, type SanctionKind } from '../api'
import { Chip, NotAvailable, Problem, ago, fmtTime, useConfirm, useLoad, useRun } from '../kit'
import { Embed } from './Embed'

const ROLES: UserRole[] = ['owner', 'admin', 'mod', 'trial', 'user']
const SUSPEND = [{ label: '1 hour', ms: 3600e3 }, { label: '24 hours', ms: 864e5 }, { label: '7 days', ms: 6048e5 }]
const ROLE_COPY: Record<UserRole, string> = {
  owner: 'The owner role moves only through Transfer ownership.',
  admin: 'Admins open the admin console and act within the permissions the owner has set.',
  mod: 'Mods moderate within the permissions the owner has set. They cannot change roles.',
  trial: 'Trial mods are on probation with limited powers: they can review reports and hide messages.',
  user: 'They lose access to the admin console at once.',
}
const HANDLE_RE = /^[a-zA-Z0-9_]{3,24}$/
type Detail = AdminUser & { nextAccess?: boolean; pfpEffect?: string | null; frozenAt?: number | null; loans?: Loan[]; aiExempt?: boolean }
const PFP_FX = ['glow', 'pulse', 'ocean', 'ice', 'toxic', 'fire', 'neon', 'rainbow', 'gold', 'galaxy'] as const

/** Wealth tags in the shop (worker: src/cosmetics.ts). */
const LENGTHS: [number, string][] = [[10, '10 minutes'], [60, '1 hour'], [360, '6 hours'], [1440, '1 day'], [10080, '7 days'], [43200, '30 days']]
const WEALTH_TAGS: Record<string, string> = { w2: 'Centenaire', w3: 'Thousandaire', w4: 'Ten-Thousandaire', w5: 'Hundred-Thousandaire', w6: 'Millionaire', w7: 'Decamillionaire', w8: 'Centimillionaire', w9: 'Billionaire' }

export function UserDrawer({ me, userId, onClose }: { me: Me; userId: number; onClose: () => void }) {
  const detail = useLoad(() => adminApi.user(userId), [userId])
  const user = detail.data?.user as Detail | undefined
  const policy = useSafety()
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()
  const [banOpen, setBanOpen] = useState(false)
  const [banReason, setBanReason] = useState('')
  const [name, setName] = useState('')
  const [handle, setHandle] = useState('')
  const [pw, setPw] = useState('')
  const [deleteName, setDeleteName] = useState('')
  const [peek, setPeek] = useState(false)
  const [balance, setBalance] = useState<number | null>(null)
  const [tag, setTagId] = useState('w2')
  const [credits, setCredits] = useState('100')
  const [fx, setFx] = useState<string | null | undefined>(undefined)

  useEffect(() => { if (user) { setName(user.displayName); setHandle(user.username) } }, [user?.id, user?.displayName, user?.username]) // eslint-disable-line react-hooks/exhaustive-deps

  if (detail.error) return <div className="adm-drawer-body" data-testid="admin-user-drawer"><Problem message={detail.error} onRetry={detail.reload} /></div>
  if (!user) return <div className="adm-drawer-body" data-testid="admin-user-drawer"><p className="adm-sub">Loading...</p></div>

  const isSelf = user.id === me.id
  const hier = hierarchyReason(me, user)
  const reach = !hier
  const banned = !!user.bannedAt
  const suspended = !!user.suspendedUntil && user.suspendedUntil > Date.now()
  const needReason = policy.requireReason ? 'required' : 'optional'
  const refresh = () => detail.reload()

  const patch = async (body: AdminUserPatch, ok: string) => {
    const r = await run(() => adminApi.updateUser(userId, body), ok)
    if (r) detail.setData((d) => (d ? { ...d, user: r } : d))
    return !!r
  }
  const toggleVerified = async () => {
    const on = !user.verified
    if (!on && !(await ask({ title: `Remove ${user.displayName}'s verified tick?`, confirmLabel: 'Remove tick', danger: true }))) return
    await run(() => req('POST', `/admin/users/${user.id}/verify`, { verified: on }), on ? 'Verified. Renaming removes the tick.' : 'Verified tick removed')
    refresh()
  }
  const changeRole = async (role: UserRole) => {
    if (role === user.role) return
    const a = await ask({ title: `Make @${user.username} ${ROLE_LABEL[role].toLowerCase()}?`, body: ROLE_COPY[role], confirmLabel: `Make ${ROLE_LABEL[role].toLowerCase()}`, danger: role === 'user' })
    if (a) await patch({ role }, `Role changed to ${ROLE_LABEL[role]}`)
  }
  const ban = async () => { if (await patch({ banned: true, banReason: banReason.trim(), ...(banReason.trim() ? { reason: banReason.trim() } : {}) }, 'Banned')) { setBanOpen(false); setBanReason('') } }
  const suspend = async (ms: number, label: string) => {
    const a = await ask({ title: `Suspend @${user.username} for ${label}?`, body: 'They can read but cannot chat until it ends.', confirmLabel: 'Suspend', danger: true, reason: needReason })
    if (a) await patch({ suspendedUntil: Date.now() + ms, ...(a.reason ? { reason: a.reason } : {}) }, `Suspended for ${label}`)
  }
  const saveProfile = async () => {
    const body: AdminUserPatch = {}
    if (name.trim() !== user.displayName) body.displayName = name.trim()
    if (handle.trim() !== user.username) body.username = handle.trim()
    const r = await run(async () => { try { return await adminApi.updateUser(userId, body) } catch (e) { throw e instanceof ApiError && e.status === 409 ? new Error('That @handle is taken. Pick another.') : e } }, 'Name saved')
    if (r) detail.setData((d) => (d ? { ...d, user: r } : d))
  }
  const logoutAll = async () => {
    const a = await ask({ title: `Sign @${user.username} out everywhere?`, body: 'Every session ends. They will need to sign in again.', confirmLabel: 'Sign out everywhere', danger: true })
    if (a) await run(() => adminUx2Api.logoutAll(userId), 'Signed out of every session')
  }
  const deleteUser = async () => {
    const a = await ask({ title: `Delete @${user.username}?`, body: 'They are signed out and hidden right away, with everything they sent. You have 7 days to bring them back under Recently deleted. After that it is all erased.', confirmLabel: 'Delete account', danger: true, reason: needReason })
    if (!a) return
    const r = await run(() => adminApi.deleteUser(userId, a.reason || undefined), 'Account deleted')
    if (r !== undefined) onClose()
  }
  const hideDay = async () => {
    const a = await ask({ title: `Hide everything @${user.username} sent in the last 24 hours?`, body: 'The messages disappear for everyone but staff. You can bring them back from the staff action log.', confirmLabel: 'Hide them', danger: true })
    if (a) await run(async () => { const r = await ownerApi.hideDay(userId); return r }, 'Hidden')
  }
  const setEffect = async (e: string | null) => {
    const r = await run(() => xApi.setPfpEffect(userId, e), e ? `Gave ${e} effect` : 'Effect removed')
    if (r !== undefined) setFx(e)
  }
  const giveCredits = async (sign: 1 | -1) => {
    const n = Math.floor(Number(credits))
    const r = await run(() => xApi.grantCredits(userId, n * sign), sign > 0 ? `Gave ${n.toLocaleString()} credits` : `Took back ${n.toLocaleString()} credits`)
    if (r) setBalance(r.credits)
  }
  const setTag = (on: boolean) => run(() => xApi.setTag(userId, tag, on), on ? `Gave the ${WEALTH_TAGS[tag]} tag` : `Took away the ${WEALTH_TAGS[tag]} tag`)
  const creditsOk = Number.isInteger(Number(credits)) && Number(credits) >= 1 && Number(credits) <= 1e10
  const assignable = assignableRoles(me.role)
  const canBan = can(me, 'ban_users') && reach
  const canSuspend = can(me, 'suspend_users') && reach
  const canWarn = can(me, 'issue_warnings') && reach
  const canMute = can(me, 'mute_users') && reach
  const canRole = can(me, 'manage_roles') && reach && !banned
  const canEdit = can(me, 'edit_users') && reach
  const canDelete = can(me, 'delete_users') && reach && !isSelf && (me.role === 'owner' || !policy.ownerOnlyDelete)
  const nameOk = name.trim().length > 0 && name.trim().length <= 40 && HANDLE_RE.test(handle.trim())
  const dirty = name.trim() !== user.displayName || handle.trim() !== user.username

  // Servers without penalties (the older one): a plain ban and suspension.
  const oldTools = (
    <>
      {canBan && !banned && <div className="adm-row"><Button variant="danger" data-testid="admin-ban" disabled={busy} aria-expanded={banOpen} onClick={() => setBanOpen((o) => !o)}>Ban...</Button></div>}
      {canBan && banOpen && !banned && (
        <div className="adm-stack">
          <Input label={policy.requireReason ? 'Why (required, kept in the audit log)' : 'Why (optional, kept in the audit log)'} value={banReason} maxLength={300} onChange={(e) => setBanReason(e.target.value)} />
          <div className="adm-row">
            <Button variant="secondary" onClick={() => setBanOpen(false)}>Cancel</Button>
            <Button variant="danger" data-testid="admin-ban-submit" disabled={busy || (policy.requireReason && banReason.trim().length < 3)} onClick={() => void ban()}>Ban this person</Button>
          </div>
        </div>
      )}
      {canSuspend && !banned && (
        <div className="adm-row">
          <span className="adm-sub">Suspend for</span>
          {SUSPEND.map((s) => <Button key={s.label} size="sm" variant="secondary" disabled={busy} onClick={() => void suspend(s.ms, s.label)}>{s.label}</Button>)}
        </div>
      )}
    </>
  )

  return (
    <div className="adm-drawer-body" data-testid="admin-user-drawer">
      {node}
      <div className="adm-user-head">
        <Avatar name={user.displayName} src={user.avatarUrl ?? undefined} size="xl" color={user.avatarColor} effect={(fx !== undefined ? fx : user.pfpEffect) ?? undefined} />
        <div className="adm-grow">
          <strong style={{ fontSize: 'var(--ds-text-xl)' }}>{user.displayName}<VerifiedTick verified={user.verified} /></strong>
          <div className="adm-sub">@{user.username} · joined {ago(user.createdAt)}</div>
          <div className="adm-row" style={{ marginTop: 4 }}>
            <Chip tone="accent">{ROLE_LABEL[user.role]}</Chip>
            <CustomRoleBadges roles={user.customRoles} />
            {banned && <Chip tone="danger">Banned{user.banReason ? `: ${user.banReason}` : ''}</Chip>}
            {suspended && <Chip tone="warn">Suspended until {fmtTime(user.suspendedUntil)}</Chip>}
            {!banned && !suspended && <Chip tone="success">Active</Chip>}
          </div>
        </div>
      </div>

      <div className="adm-row">
        {me.role === 'owner' && <Button size="sm" variant="secondary" data-testid="admin-verify-user" disabled={busy} onClick={() => void toggleVerified()}>{user.verified ? 'Remove verified' : 'Verify tick'}</Button>}
        {can(me, 'spectate_conversations') && !isSelf && <Button size="sm" variant="secondary" data-testid="admin-viewas-user" onClick={() => requestViewAs(user.id)}>View as {user.displayName}</Button>}
        {can(me, 'impersonate_users') && !isSelf && (me.role === 'owner' || reach) && <Button size="sm" variant="secondary" data-testid="admin-impersonate" onClick={() => setPeek(true)}>Read-only snapshot</Button>}
      </div>
      {hier && !isSelf && <p className="adm-sub" data-testid="admin-user-reach">{hier} Only viewing is possible.</p>}

      {(canBan || canSuspend || canWarn || canMute || canRole) && (
        <div className="adm-section">
          <h4>Moderation</h4>
          {(banned || suspended || user.strikes > 0) && (
            <div className="adm-row">
              {canBan && banned && <Button size="sm" variant="secondary" data-testid="admin-unban" disabled={busy} onClick={() => void patch({ banned: false }, 'Unbanned')}>Unban</Button>}
              {canSuspend && suspended && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void patch({ suspendedUntil: null }, 'They can chat again')}>Let them chat again</Button>}
              {canSuspend && user.strikes > 0 && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void patch({ resetStrikes: true }, 'Strikes reset')}>Reset strikes ({user.strikes})</Button>}
            </div>
          )}
          {(canBan || canSuspend || canWarn || canMute) && <Sanctions userId={userId} username={user.username} allowed={[...(canWarn ? ['warn' as const] : []), ...(canMute ? ['mute' as const] : []), ...(canSuspend ? ['limit' as const] : []), ...(canBan && !banned ? ['ban' as const] : [])]} onChanged={refresh} fallback={oldTools} />}
          {canRole && (
            <label className="adm-row">
              <span className="adm-sub">Role</span>
              <select className="adm-select" data-testid="admin-role-select" value={user.role} disabled={busy} onChange={(e) => void changeRole(e.target.value as UserRole)}>
                {ROLES.map((r) => { const ok = r === user.role || assignable.includes(r); return <option key={r} value={r} disabled={!ok}>{ROLE_LABEL[r]}{!ok ? ' (not yours to assign)' : ''}</option> })}
              </select>
            </label>
          )}
        </div>
      )}

      {me.role === 'owner' && !isSelf && (
        <div className="adm-section" data-testid="admin-owner-powers">
          <h4>Powers</h4>
          <PowerButtons person={user} onChanged={refresh} />
          {user.aiExempt !== undefined && (
            <label className="adm-item" style={{ cursor: 'pointer' }}>
              <span className="adm-item-main"><strong>Skip the AI check</strong><span className="adm-sub">The AI stops flagging their messages and pictures. The word filter and reports still work.</span></span>
              <Switch checked={user.aiExempt} disabled={busy} data-testid="admin-ai-exempt" aria-label="Skip the AI check"
                onChange={(on) => void run(() => ownerApi.aiExempt(userId, on), on ? `The AI skips ${user.displayName} now` : `The AI checks ${user.displayName} again`).then((x) => { if (x !== undefined) refresh() })} />
            </label>
          )}
          <div className="adm-row">
            <Button size="sm" variant="secondary" disabled={busy} data-testid="admin-hide-day" onClick={() => void hideDay()}>Hide everything they sent today</Button>
          </div>
        </div>
      )}
      {me.role === 'owner' && (
        <Fold title="Credits, tag and picture effect">
          <form className="adm-row" style={{ alignItems: 'flex-end' }} data-testid="admin-credits" onSubmit={(e) => { e.preventDefault(); if (creditsOk) void giveCredits(1) }}>
            <Input label="Amount (up to 10 billion)" type="number" min={1} max={1e10} value={credits} onChange={(e) => setCredits(e.target.value)} data-testid="admin-credits-amount" />
            <Button type="submit" disabled={busy || !creditsOk} data-testid="admin-credits-give">Give</Button>
            <Button type="button" variant="secondary" disabled={busy || !creditsOk} data-testid="admin-credits-take" onClick={() => void giveCredits(-1)}>Take back</Button>
          </form>
          <p className="adm-sub">{balance === null ? 'They can spend these in the shop. Given credits do not count toward Ranks.' : `Balance now: ${balance.toLocaleString()} credits`}</p>
          <div className="adm-row" style={{ alignItems: 'flex-end' }}>
            <label className="field"><span className="label">Wealth tag</span>
              <select className="input" value={tag} data-testid="admin-tag" onChange={(e) => setTagId(e.target.value)}>{Object.entries(WEALTH_TAGS).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
            </label>
            <Button disabled={busy} data-testid="admin-tag-give" onClick={() => void setTag(true)}>Give tag</Button>
            <Button variant="secondary" disabled={busy} data-testid="admin-tag-take" onClick={() => void setTag(false)}>Take away</Button>
          </div>
          <div className="adm-fx" data-testid="admin-pfp-effect">
            <span className="adm-sub">Profile picture effect</span>
            <div className="adm-fx-row">
              {[null, ...PFP_FX].map((e) => {
                const cur = fx !== undefined ? fx : (user.pfpEffect ?? null)
                return (
                  <button key={e ?? 'none'} type="button" className={`adm-fx-opt${cur === e ? ' is-on' : ''}`} disabled={busy} aria-pressed={cur === e}
                    data-testid={`admin-pfp-fx-${e ?? 'none'}`} onClick={() => void setEffect(e)}>
                    <Avatar size="sm" name={user.displayName} src={user.avatarUrl ?? undefined} color={user.avatarColor} effect={e ?? undefined} />
                    <span>{e ?? 'None'}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </Fold>
      )}
      {canEdit && (
        <Fold title="Name and @handle" testid="admin-user-edit">
          <div className="adm-form">
            <Input label="Display name" data-testid="admin-user-edit-name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            <Input label="@handle" data-testid="admin-user-edit-username" maxLength={24} autoComplete="off" spellCheck={false} value={handle} onChange={(e) => setHandle(e.target.value)} error={handle && !HANDLE_RE.test(handle.trim()) ? '3 to 24 letters, numbers or underscores.' : undefined} />
            <Button data-testid="admin-user-edit-save" disabled={busy || !dirty || !nameOk} onClick={() => void saveProfile()}>Save</Button>
          </div>
        </Fold>
      )}
      <Fold title="Staff notes"><Embed><NotesSection userId={userId} onChanged={refresh} canWarn={can(me, 'suspend_users') && reach} /></Embed></Fold>
      <Fold title="Badges, themes and devices"><Embed>
        <DeviceBan me={me} user={user} />
        <NameHoldSection me={me} user={user} onChanged={refresh} />
        <UserCustomRoles me={me} user={user} onChanged={refresh} />
        <AdminThemeGrants me={me} user={user} />
        <GeneralReset me={me} user={user} />
      </Embed></Fold>
      {can(me, 'view_analytics') && <Fold title="Activity"><Embed><AdminUserStats me={me} userId={userId} /></Embed></Fold>}

      {can(me, 'view_timeline') && <Fold title="Timeline"><Timeline userId={userId} /></Fold>}
      {can(me, 'view_alts') && (me.role === 'owner' || me.role === 'admin') && <Fold title="Possible alt accounts"><Alts userId={userId} onOpen={undefined} /></Fold>}
      {reach && (can(me, 'logout_users') || can(me, 'reset_passwords') || canDelete) && (
        <Fold title="Sign-in and deleting">
          {can(me, 'logout_users') && <div className="adm-row"><Button variant="secondary" data-testid="admin-logout-all" disabled={busy} onClick={() => void logoutAll()}>Sign out everywhere</Button></div>}
          {can(me, 'reset_passwords') && (
            <div className="adm-form">
              <Input label="New password (8+ characters)" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <Button variant="secondary" disabled={busy || pw.length < 8} onClick={async () => { const a = await ask({ title: `Reset @${user.username}'s password?`, body: 'Their sessions are signed out and they must use the new password.', confirmLabel: 'Reset password', danger: true }); if (a) { const r = await run(() => adminApi.resetPassword(userId, pw), 'Password reset'); if (r !== undefined) setPw('') } }}>Reset password</Button>
            </div>
          )}
          {canDelete && (
            <div className="adm-form">
              <Input label={`Type @${user.username} to delete`} value={deleteName} onChange={(e) => setDeleteName(e.target.value)} />
              <Button variant="danger" data-testid="admin-delete-user" disabled={busy || deleteName !== user.username} onClick={() => void deleteUser()}>Delete account</Button>
            </div>
          )}
        </Fold>
      )}

      <Sheet open={peek} onClose={() => setPeek(false)} title={`Snapshot of ${user.displayName}`} side="right">
        {peek && <Impersonate userId={userId} />}
      </Sheet>
    </div>
  )
}

/** One closed part of the panel. What is inside loads the first time it is opened. */
function Fold({ title, testid, children }: { title: string; testid?: string; children: ReactNode }) {
  const [seen, setSeen] = useState(false)
  return (
    <details className="adm-fold" data-testid={testid} onToggle={(e) => { if (e.currentTarget.open) setSeen(true) }}>
      <summary>{title}<Icon name="chevron-down" size={16} /></summary>
      {seen && <div className="adm-fold-body">{children}</div>}
    </details>
  )
}

/** Warn, mute, limit or ban, with what happened before. `fallback` is for a server without penalties. */
function Sanctions({ userId, username, allowed, onChanged, fallback }: { userId: number; username: string; allowed: SanctionKind[]; onChanged: () => void; fallback: ReactNode }) {
  const list = useLoad(() => xApi.sanctions(userId), [userId])
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()
  const [kind, setKind] = useState<SanctionKind>(allowed.includes('mute') ? 'mute' : allowed[0] ?? 'warn')
  const [minutes, setMinutes] = useState(60)
  const [limit, setLimit] = useState<LimitMode>('slow')
  const [reason, setReason] = useState('')
  const kinds: { id: SanctionKind; label: string }[] = ([{ id: 'warn', label: 'Warn' }, { id: 'mute', label: 'Mute' }, { id: 'limit', label: 'Limit' }, { id: 'ban', label: 'Ban' }] as { id: SanctionKind; label: string }[]).filter((k) => allowed.includes(k.id))
  const long = LENGTHS.find((x) => x[0] === minutes)?.[1] ?? 'as long as you like'
  const submit = async () => {
    const verb = kind === 'warn' ? `Warn @${username}?` : kind === 'mute' ? `Mute @${username} for ${long}?` : kind === 'ban' ? `Ban @${username}${minutes ? ` for ${long}` : ''}?` : `Limit @${username}?`
    const body = kind === 'warn' ? 'They get a warning and a strike. Enough strikes lead to an automatic penalty.' : kind === 'limit' ? 'They keep access but with the chosen restriction.' : kind === 'ban' ? (minutes ? 'They are signed out until it ends. You can lift it early.' : 'They are signed out and cannot come back until someone lifts it.') : 'They can read but not write. It ends by itself, or you can lift it early.'
    const a = await ask({ title: verb, body, confirmLabel: kind === 'warn' ? 'Send warning' : kind === 'mute' ? 'Mute' : kind === 'ban' ? 'Ban' : 'Limit', danger: kind === 'ban' })
    if (!a) return
    const r = await run(() => xApi.sanction(userId, { kind, reason: reason.trim(), ...(kind !== 'warn' && minutes ? { minutes } : {}), ...(kind === 'limit' ? { limit } : {}) }), 'Done')
    if (r !== undefined) { setReason(''); list.reload(); onChanged() }
  }
  const lift = async (sid: number) => {
    const a = await ask({ title: 'Lift this early?', body: 'It stops straight away. Strikes stay on their record.', confirmLabel: 'Lift it' })
    if (a) { const r = await run(() => xApi.liftSanction(userId, sid), 'Lifted'); if (r !== undefined) { list.reload(); onChanged() } }
  }
  const d = list.data
  return (
    <div className="adm-stack" style={{ gap: 'var(--ds-space-2)' }} data-testid="admin-sanctions">
      {node}
      {list.missing ? fallback : list.error ? <Problem message={list.error} onRetry={list.reload} /> : (
        <>
          <div className="adm-pills" role="group" aria-label="Kind">
            {kinds.map((k) => <button key={k.id} type="button" className="adm-pill" aria-pressed={kind === k.id} onClick={() => { setKind(k.id); if (k.id === 'mute' && !minutes) setMinutes(60) }}>{k.label}</button>)}
          </div>
          <div className="adm-form">
            {kind === 'limit' && (
              <label className="adm-stack" style={{ gap: 4 }}><span className="adm-sub">Limit</span>
                <select className="adm-select" value={limit} onChange={(e) => setLimit(e.target.value as LimitMode)}>
                  <option value="slow">Slow mode (one message every 30 seconds)</option><option value="readonly">Read-only</option><option value="nomedia">No pictures or files</option>
                </select>
              </label>
            )}
            {kind !== 'warn' && (
              <label className="adm-stack" style={{ gap: 4 }}><span className="adm-sub">For how long</span>
                <select className="adm-select" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                  {LENGTHS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
                  {kind !== 'mute' && <option value={0}>Until someone lifts it</option>}
                </select>
              </label>
            )}
          </div>
          <TextArea label={kind === 'warn' ? 'What they will see' : 'Reason (required)'} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="adm-row"><Button variant={kind === 'ban' ? 'danger' : 'primary'} disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>{kind === 'warn' ? 'Send warning' : kind === 'mute' ? 'Mute' : kind === 'ban' ? 'Ban' : 'Limit'}</Button></div>
          {(d?.sanctions ?? []).length > 0 && (
            <ul className="adm-timeline">
              {d!.sanctions.map((s) => (
                <li key={s.id}>
                  <div className="adm-row">
                    <Chip tone={s.active ? 'danger' : 'neutral'}>{s.kind}{s.limit ? `: ${s.limit}` : ''}</Chip>
                    <span className="adm-sub">{fmtTime(s.createdAt)}{s.endsAt ? ` until ${fmtTime(s.endsAt)}` : ''}{s.by ? ` by ${s.by.displayName}` : ''}</span>
                    {s.active && s.kind !== 'warn' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void lift(s.id)}>Lift</Button>}
                  </div>
                  {s.reason && <div className="adm-sub">{s.reason}</div>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

function Timeline({ userId }: { userId: number }) {
  const t = useLoad(() => xApi.timeline(userId), [userId])
  if (t.missing) return <NotAvailable what="The timeline" />
  if (t.error) return <Problem message={t.error} onRetry={t.reload} />
  if (!t.data) return <p className="adm-sub">Loading...</p>
  if (!t.data.events.length) return <p className="adm-sub">Nothing to show yet.</p>
  return (
    <ul className="adm-timeline" data-testid="admin-timeline">
      {t.data.events.map((e, i) => <li key={i}><div>{e.text}</div><span className="adm-sub">{fmtTime(e.at)}</span></li>)}
    </ul>
  )
}

function Alts({ userId, onOpen }: { userId: number; onOpen?: (id: number) => void }) {
  const a = useLoad(() => xApi.alts(userId), [userId])
  if (a.missing) return <NotAvailable what="Alt-account hints" />
  if (a.error) return <Problem message={a.error} onRetry={a.reload} />
  if (!a.data) return <p className="adm-sub">Loading...</p>
  return (
    <div className="adm-stack" data-testid="admin-alts">
      <p className="adm-sub">Hints only: shared devices or networks are not proof. Staff only. Looking here is written to the audit log.</p>
      {!a.data.alts.length && <p className="adm-sub">No likely alt accounts found.</p>}
      {a.data.alts.map((x) => (
        <div key={x.id} className="adm-item" style={{ padding: 0 }}>
          <div className="adm-item-main">
            <strong>{x.displayName} {x.banned && <Chip tone="danger">Banned</Chip>}</strong>
            <span className="adm-sub">@{x.username}{x.lastSeenAt ? ` · seen ${ago(x.lastSeenAt)}` : ''}</span>
            <div className="adm-row">{x.reasons.map((r) => <Chip key={r} tone="warn">{r}</Chip>)}</div>
          </div>
          {onOpen && <Button size="sm" variant="secondary" onClick={() => onOpen(x.id)}>Open</Button>}
        </div>
      ))}
    </div>
  )
}

function Impersonate({ userId }: { userId: number }) {
  const s = useLoad<ImpersonateSnapshot>(() => xApi.impersonate(userId), [userId])
  return (
    <div className="adm-stack" data-testid="admin-impersonate-sheet">
      <div className="adm-banner" role="note">Read-only snapshot. You are looking at what this person sees. Nothing you do here can send, edit or delete. This view is logged.</div>
      {s.missing && <NotAvailable what="The read-only snapshot" />}
      {s.error && <Problem message={s.error} onRetry={s.reload} />}
      {s.data && (
        <>
          <section className="adm-stack"><h4 style={{ margin: 0 }}>Their chats ({s.data.conversations.length})</h4>
            <div className="adm-list">{s.data.conversations.map((c) => <div key={c.id} className="adm-item"><span className="adm-item-main">{c.name ?? `Chat ${c.id}`}</span>{!!c.unreadCount && <Chip tone="accent">{c.unreadCount} unread</Chip>}</div>)}</div>
          </section>
          <section className="adm-stack"><h4 style={{ margin: 0 }}>Recent messages</h4>
            <div className="adm-list">{s.data.recentMessages.map((m) => <div key={m.id} className="adm-item"><div className="adm-item-main"><span>{m.body || '(attachment)'}</span><span className="adm-sub">{m.author?.displayName ?? 'Someone'} · chat {m.conversationId} · {fmtTime(m.createdAt)}</span></div></div>)}</div>
          </section>
        </>
      )}
      {!s.data && !s.missing && !s.error && <p className="adm-sub">Loading...</p>}
    </div>
  )
}
