import { useId, useState, type FormEvent } from 'react'
import { adminApi, type CreateInviteInput, type Invite, type RegistrationMode } from '../../adminApi'
import { errorMessage } from '../../api'
import { confirmDialog, EmptyState, Skeleton, toast } from '../../ui'
import { fmtDateTime, useLoader, type Loader } from './shared'
import type { AdminTab } from './AdminConsole'
import { copyText } from './feat/clipboard'
import './feat/feat.css'

const MAX_NOTE = 200
const MAX_USES = 10_000

const EXPIRY_OPTIONS: { value: string; label: string; hours?: number }[] = [
  { value: '1', label: '1 hour', hours: 1 },
  { value: '24', label: '24 hours', hours: 24 },
  { value: '168', label: '7 days', hours: 168 },
  { value: '720', label: '30 days', hours: 720 },
  { value: 'never', label: 'Never' },
]

const MODE_TEXT: Record<RegistrationMode, { label: string; help: string }> = {
  open: { label: 'Open', help: 'Anyone can create an account.' },
  invite: { label: 'Invite only', help: 'New accounts need an invite code. The first account does not.' },
  closed: { label: 'Closed', help: 'No new accounts can be created.' },
}

/** Full link that AuthPage reads: ?invite=<code> prefills the code. */
export function inviteLink(code: string): string {
  return `${location.origin}/?invite=${encodeURIComponent(code)}`
}

type InviteStatus = 'active' | 'used' | 'expired'

export function inviteStatus(invite: Invite, now = Date.now()): InviteStatus {
  if (invite.expiresAt !== null && invite.expiresAt <= now) return 'expired'
  if (invite.maxUses && invite.uses >= invite.maxUses) return 'used'
  return 'active'
}

const STATUS_LABEL: Record<InviteStatus, string> = { active: 'Active', used: 'Used up', expired: 'Expired' }

export function InvitesTab(_props: { onTab?: (tab: AdminTab) => void }) {
  const settings: Loader<{ registration_mode: RegistrationMode }> = useLoader(() => adminApi.settingsV3(), [])
  const invites: Loader<{ invites: Invite[] }> = useLoader(() => adminApi.invites(), [])
  const [created, setCreated] = useState<Invite | null>(null)

  const revoke = async (invite: Invite) => {
    const ok = await confirmDialog({
      title: `Revoke invite ${invite.code}?`,
      body: 'Nobody can register with this code after it is revoked. Accounts that already used it are not affected.',
      confirmLabel: 'Revoke',
      danger: true,
    })
    if (!ok) return
    try {
      await adminApi.deleteInvite(invite.code)
      toast.success('Invite revoked')
      if (created?.code === invite.code) setCreated(null)
      invites.reload()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const mode = settings.data?.registration_mode ?? null

  return (
    <div className="admin-dashboard" data-testid="admin-invites">
      <section className="admin-panel" aria-labelledby="inv-mode-heading">
        <div className="feat-mode-card">
          <div>
            <h3 id="inv-mode-heading" className="feat-section-title" style={{ margin: 0 }}>
              Registration
            </h3>
            {settings.error && <div className="form-error">{settings.error}</div>}
            {!settings.data && !settings.error && <Skeleton w={220} h={18} />}
            {mode && (
              <p className="muted-text" style={{ margin: '4px 0 0' }} data-testid="admin-registration-mode">
                <strong>{MODE_TEXT[mode].label}.</strong> {MODE_TEXT[mode].help}
              </p>
            )}
          </div>
          <button
            type="button"
            className="btn small"
            onClick={() => document.getElementById('settings-registration')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            Change sign-up mode
          </button>
        </div>
      </section>

      <CreateInvite
        onCreated={(invite) => {
          setCreated(invite)
          invites.reload()
        }}
      />
      {created && <CreatedInvite invite={created} onDismiss={() => setCreated(null)} />}

      <section className="admin-panel" aria-labelledby="inv-list-heading">
        <div className="panel-head">
          <h3 id="inv-list-heading">Invite codes</h3>
          <button type="button" className="btn small ghost" onClick={invites.reload}>
            Refresh
          </button>
        </div>
        {invites.error && <div className="form-error">{invites.error}</div>}
        {!invites.data && !invites.error && <Skeleton w="100%" h={140} radius={10} />}
        {invites.data && invites.data.invites.length === 0 && (
          <EmptyState title="No invite codes" body="Create one above, then share its link with the person you want to invite." />
        )}
        {invites.data && invites.data.invites.length > 0 && (
          <div className="table-wrap feat-table-scroll">
            <table className="admin-table" data-testid="admin-invite-table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Note</th>
                  <th scope="col" className="num">
                    Uses
                  </th>
                  <th scope="col" className="feat-hide-sm">
                    Expires
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col" className="feat-hide-sm">
                    Created
                  </th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invites.data.invites.map((inv) => {
                  const status = inviteStatus(inv)
                  return (
                    <tr key={inv.code} className={created?.code === inv.code ? 'feat-recent-row' : undefined}>
                      <td className="feat-code">{inv.code}</td>
                      <td>{inv.note || <span className="muted-text">—</span>}</td>
                      <td className="num">
                        {inv.uses.toLocaleString()} / {inv.maxUses ? inv.maxUses.toLocaleString() : '∞'}
                      </td>
                      <td className="feat-hide-sm">{inv.expiresAt ? fmtDateTime(inv.expiresAt) : 'Never'}</td>
                      <td>
                        <span className={`feat-status-chip ${status}`} data-status={status}>
                          {STATUS_LABEL[status]}
                        </span>
                      </td>
                      <td className="feat-hide-sm">
                        {fmtDateTime(inv.createdAt)}
                        {inv.createdBy?.displayName && <span className="feat-delta-sub"> by {inv.createdBy.displayName}</span>}
                      </td>
                      <td>
                        <div className="feat-row-actions">
                          <button
                            type="button"
                            className="btn small ghost"
                            onClick={async () => {
                              const done = await copyText(inviteLink(inv.code))
                              if (done) toast.success('Invite link copied')
                              else toast.error('Could not copy the link.')
                            }}
                          >
                            Copy link<span className="sr-only"> for {inv.code}</span>
                          </button>
                          <button type="button" className="btn small ghost" onClick={() => revoke(inv)}>
                            Revoke<span className="sr-only"> {inv.code}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

function CreateInvite({ onCreated }: { onCreated: (invite: Invite) => void }) {
  const uid = useId()
  const [note, setNote] = useState('')
  const [maxUses, setMaxUses] = useState('')
  const [expiry, setExpiry] = useState('168')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    const input: CreateInviteInput = {}
    if (maxUses.trim()) {
      const n = Number(maxUses)
      if (!Number.isInteger(n) || n < 1 || n > MAX_USES) {
        setError(`Max uses must be a whole number from 1 to ${MAX_USES.toLocaleString()}, or empty for unlimited.`)
        return
      }
      input.maxUses = n
    }
    const opt = EXPIRY_OPTIONS.find((o) => o.value === expiry)
    if (opt?.hours) input.expiresInHours = opt.hours
    if (note.trim()) input.note = note.trim().slice(0, MAX_NOTE)

    setBusy(true)
    try {
      const res = await adminApi.createInvite(input)
      setNote('')
      onCreated(res.invite)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="admin-panel" aria-labelledby={`${uid}-heading`}>
      <h3 id={`${uid}-heading`} className="feat-section-title" style={{ margin: 0 }}>
        Create an invite
      </h3>
      <form className="feat-form-grid" style={{ marginTop: 12 }} onSubmit={submit} noValidate aria-label="Create invite">
        <div className="field feat-pattern-field">
          <label htmlFor={`${uid}-note`}>Note (only admins see it)</label>
          <input
            id={`${uid}-note`}
            className="input"
            value={note}
            maxLength={MAX_NOTE}
            placeholder="e.g. Book club, June cohort"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${uid}-uses`}>Max uses</label>
          <input
            id={`${uid}-uses`}
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_USES}
            placeholder="Unlimited"
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${uid}-expiry`}>Expires after</label>
          <select id={`${uid}-expiry`} className="input" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div>
            <button type="submit" className="btn primary" disabled={busy} data-testid="admin-invite-create">
              {busy ? 'Creating...' : 'Create invite'}
            </button>
          </div>
        </div>
      </form>
    </section>
  )
}

function CreatedInvite({ invite, onDismiss }: { invite: Invite; onDismiss: () => void }) {
  const uid = useId()
  const link = inviteLink(invite.code)
  return (
    <div className="feat-created" style={{ marginTop: 14 }} data-testid="admin-invite-created" role="status">
      <strong>Invite created</strong>
      <div>
        <span className="muted-text">Code</span>
        <div className="feat-code" data-testid="admin-invite-code">
          {invite.code}
        </div>
      </div>
      <div>
        <label htmlFor={`${uid}-link`} className="muted-text">
          Invite link
        </label>
        <div className="feat-link-row">
          <input id={`${uid}-link`} className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
          <button
            type="button"
            className="btn small primary"
            onClick={async () => {
              const done = await copyText(link)
              if (done) toast.success('Invite link copied')
              else toast.error('Could not copy. Select the link and copy it by hand.')
            }}
          >
            Copy link
          </button>
          <button
            type="button"
            className="btn small"
            onClick={async () => {
              const done = await copyText(invite.code)
              if (done) toast.success('Code copied')
              else toast.error('Could not copy the code.')
            }}
          >
            Copy code
          </button>
        </div>
      </div>
      <div className="btn-row">
        <button type="button" className="btn small ghost" onClick={onDismiss}>
          Done
        </button>
      </div>
    </div>
  )
}
