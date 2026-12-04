// ---- v4:CLIENT-ADMIN ----
import { useEffect, useMemo, useState } from 'react'
import { adminApi, adminV4Api, type RolePermissions } from '../../adminApi'
import type { AdminUser, Me, UserRole } from '../../types'
import { confirmDialog } from '../../ui'
import { RoleBadge } from '../RoleBadge'
import { ROLE_LABEL, PERMISSION_LABEL, isOwner as isOwnerOf } from './access'
import { Guard, Notice, useLoader, useNotice } from './shared'

interface Area {
  id: string
  title: string
  blurb: string
  keys: string[]
}

/** Permission keys grouped by the area they touch, with plain-language descriptions. */
export const AREAS: Area[] = [
  { id: 'users', title: 'Users', blurb: 'Looking up, changing and removing accounts.', keys: ['view_users', 'edit_users', 'ban_users', 'suspend_users', 'delete_users', 'reset_passwords', 'logout_users', 'manage_roles', 'assign_custom_roles', 'manage_custom_roles', 'profile_staff_actions', 'lock_names'] },
  { id: 'moderation', title: 'Moderation', blurb: 'The review queue, messages and the word filter.', keys: ['review_flags', 'hide_messages', 'delete_messages', 'view_deleted_messages', 'manage_blocklist'] },
  { id: 'content', title: 'Content', blurb: 'Reading private conversations and sending announcements.', keys: ['view_conversations', 'spectate_conversations', 'broadcast'] },
  { id: 'settings', title: 'Settings', blurb: 'Site configuration that everyone feels.', keys: ['manage_settings', 'manage_ai', 'manage_invites'] },
  { id: 'data', title: 'Data', blurb: 'Statistics, the audit trail and exports.', keys: ['view_dashboard', 'view_audit', 'export_data', 'view_analytics', 'view_user_graph', 'view_system', 'view_usage', 'undo_audit'] },
  { id: 'discipline', title: 'Discipline (1.5)', blurb: 'Warnings, mutes, history and bulk clean-up.', keys: ['issue_warnings', 'mute_users', 'view_timeline', 'view_alts', 'bulk_actions', 'impersonate_users'] },
  { id: 'site15', title: 'Site (1.5)', blurb: 'Lockdown, kill switches and early access.', keys: ['site_control', 'manage_next_access'] },
]

export const DESCRIPTIONS: Record<string, string> = {
  view_users: 'See the user list, profiles, notes and flags on each account.',
  edit_users: 'Change someone else’s display name and @handle.',
  ban_users: 'Ban and unban accounts. A ban signs the person out at once.',
  suspend_users: 'Suspend accounts for a set time, lift suspensions and add warnings.',
  delete_users: 'Permanently delete accounts. The owner can restrict this under Safety.',
  reset_passwords: 'Set a new password for an account. Its sessions end.',
  logout_users: 'Sign an account out of every device.',
  manage_roles: 'Move people between user, mod and admin. Hierarchy rules still apply.',
  lock_names: 'Lock someone’s display name and @handle so they cannot change them. Staff with edit_users can still rename them.',
  profile_staff_actions: 'Show a Staff menu on profile cards with the user actions this role already has. The admin console is unaffected.',
  assign_custom_roles: 'Give people custom roles and take them away. Only roles whose permissions you hold yourself.',
  manage_custom_roles: 'Create, edit, reorder and delete custom roles: their symbol, colour, permissions, perks and stats.',
  review_flags: 'Uphold or dismiss AI and member reports in the moderation queue.',
  hide_messages: 'Hide a message from members. It can be shown again.',
  delete_messages: 'Delete a message for everyone. This cannot be undone.',
  view_deleted_messages: 'See what a deleted message said (kept for the retention period, then erased). Each view is logged.',
  manage_blocklist: 'Edit blocked words and phrases, and test them against text.',
  view_conversations: 'Read private conversation transcripts. The owner can require a reason each time.',
  spectate_conversations: 'Watch any chat in real time, read-only.',
  broadcast: 'Send an announcement straight to everyone online.',
  manage_settings: 'General settings: app name, branding, maintenance mode and announcements.',
  manage_ai: 'AI moderation: provider, models, API keys and daily budgets.',
  manage_invites: 'Registration mode, and creating or revoking invite codes.',
  view_dashboard: 'Statistics, activity charts and moderation insights.',
  view_audit: 'The audit log of every admin action.',
  export_data: 'Download CSV exports of users and the audit log.',
  view_analytics: 'In-depth activity analytics for people, conversations and the whole site (counts and flagged excerpts).',
  view_user_graph: 'A map of who talks to whom: shared groups, DMs, replies, mentions and reactions (counts only, never message text). Reveals private relationships, so grant with care.',
  view_system: 'Storage use, background jobs, live connections and service status, with "Run now" buttons.',
  manage_permissions: 'Choose what admins and mods may do. Owner only.',
  issue_warnings: 'Give someone a formal warning. Warnings add strikes, and strikes can escalate automatically.',
  mute_users: 'Stop someone sending messages for a set time.',
  view_timeline: 'See a person’s history: sign-ups, renames, warnings, mutes, bans and reports, in order.',
  view_alts: 'See accounts that share a device or network with someone. Every look is logged.',
  bulk_actions: 'Purge someone’s last messages or change many roles at once.',
  impersonate_users: 'Open a read-only snapshot of what an account sees. Every view is logged.',
  site_control: 'Lock the site down, put it to rest and flip feature kill switches.',
  view_usage: 'See the daily database budget and heavy queries.',
  undo_audit: 'Undo staff actions from the audit log.',
  manage_next_access: 'Turn SillyChat Next early access on for people.',
  manage_safety: 'Reason rules, action limits and the other safety switches. Owner only.',
  transfer_ownership: 'Hand the owner role to another account. Owner only.',
}

const OWNER_ONLY_FALLBACK = ['manage_permissions', 'manage_safety', 'transfer_ownership']

const ROLE_DESCRIPTION: Record<UserRole, string> = {
  owner: 'Full control. Exactly one owner exists. Holds every permission, including the owner-only ones.',
  admin: 'Runs the admin console with the permissions chosen in the matrix. Cannot act on the owner.',
  mod: 'Moderation role. Holds only the permissions chosen in the matrix.',
  trial: 'Trial mod: probation tier below mod. Promote to mod (or back to user) once the owner and admins decide.',
  user: 'Everyone else. No admin console access.',
}

type Draft = Record<'admin' | 'mod' | 'trial', Set<string>>

const sameSet = (a: Set<string>, b: string[]) => a.size === b.length && b.every((k) => a.has(k))

function fromServer(p: RolePermissions): Draft {
  return { admin: new Set(p.admin), mod: new Set(p.mod), trial: new Set(p.trial ?? []) }
}

/** Owner-only keys can never be granted; they are shown locked. */
export function RolesTab({ me, onDirtyChange }: { me: Me; onDirtyChange: (dirty: boolean) => void }) {
  const isOwner = isOwnerOf(me)
  const data = useLoader(() => adminV4Api.roles(), [])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const { notice, ok, fail, setNotice } = useNotice()

  // A fresh server copy replaces the draft (after a save, or on first load).
  useEffect(() => {
    if (data.data) setDraft(fromServer(data.data.permissions))
  }, [data.data])

  const server = data.data?.permissions ?? null
  const dirty = !!draft && !!server && (!sameSet(draft.admin, server.admin) || !sameSet(draft.mod, server.mod) || !sameSet(draft.trial, server.trial ?? []))
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  const ownerOnly = data.data?.ownerOnly ?? OWNER_ONLY_FALLBACK
  /** Matrix rows: the known areas (keys the server reports), then anything unknown the server added. */
  const groups = useMemo(() => {
    const known = new Set(AREAS.flatMap((a) => a.keys))
    const all = data.data?.allKeys ?? []
    const extra = all.filter((k) => !known.has(k) && !ownerOnly.includes(k))
    const areas = AREAS.map((a) => ({ ...a, keys: a.keys.filter((k) => all.length === 0 || all.includes(k)) })).filter((a) => a.keys.length > 0)
    if (extra.length) areas.push({ id: 'other', title: 'Other', blurb: 'Permissions this console version does not describe yet.', keys: extra })
    return areas
  }, [data.data, ownerOnly])

  const toggle = (role: 'admin' | 'mod' | 'trial', key: string) =>
    setDraft((d) => {
      if (!d) return d
      const next = new Set(d[role])
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return { ...d, [role]: next }
    })

  const save = async () => {
    if (!draft || !data.data) return
    const payload: RolePermissions = {
      admin: data.data.allKeys.filter((k) => draft.admin.has(k) && !ownerOnly.includes(k)),
      mod: data.data.allKeys.filter((k) => draft.mod.has(k) && !ownerOnly.includes(k)),
      trial: data.data.allKeys.filter((k) => draft.trial.has(k) && !ownerOnly.includes(k)),
    }
    setSaving(true)
    setNotice(null)
    try {
      await adminV4Api.saveRolePermissions(payload)
      ok('Role permissions saved. They apply from the next action.')
      data.reload()
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  const discard = () => {
    if (server) setDraft(fromServer(server))
    setNotice(null)
  }

  if (data.error && !data.data) return <div className="form-error">{data.error}</div>
  if (!data.data || !draft) return <div className="muted-text">Loading roles...</div>

  const countOf = (role: UserRole) => data.data?.roles.find((r) => r.role === role)?.count ?? 0
  const roleOrder: UserRole[] = ['owner', 'admin', 'mod', 'trial', 'user']
  const lockReason = isOwner ? null : 'Only the owner can change role permissions.'

  return (
    <div className="admin-stack roles-tab" data-testid="admin-roles">
      <div className="role-cards" role="list" aria-label="Roles">
        {roleOrder.map((role) => (
          <div key={role} role="listitem" className={`role-card role-card-${role}`} data-testid={`admin-role-card-${role}`}>
            <div className="role-card-head">
              <span className="role-card-name">{ROLE_LABEL[role]}</span>
              <RoleBadge role={role} />
            </div>
            <span className="role-card-count" data-testid={`admin-role-count-${role}`}>
              {countOf(role).toLocaleString()} {countOf(role) === 1 ? 'account' : 'accounts'}
            </span>
            <p className="help-text">{ROLE_DESCRIPTION[role]}</p>
          </div>
        ))}
      </div>

      {/* The permission matrix is manage_permissions (owner only): everyone else sees only the role cards above. */}
      {isOwner && (
      <section className="admin-panel roles-matrix" aria-labelledby="roles-matrix-title">
        <div className="panel-head">
          <div>
            <h3 id="roles-matrix-title">Permissions</h3>
            <p className="help-text">
              Choose what admins and mods can do. Owners have everything. Permissions only apply to the admin console and the
              actions it offers.
            </p>
          </div>
        </div>
        <Notice notice={notice} />

        <div className="perm-matrix" role="table" aria-label="Permissions by role">
          <div className="perm-row perm-head" role="row">
            <span role="columnheader">Permission</span>
            <span role="columnheader" className="perm-col">
              Admin
            </span>
            <span role="columnheader" className="perm-col">
              Mod
            </span>
            <span role="columnheader" className="perm-col">
              Trial
            </span>
          </div>

          {groups.map((area) => (
            <div key={area.id} className="perm-area" role="rowgroup" aria-label={area.title}>
              <div className="perm-area-head">
                <h4>{area.title}</h4>
                <span className="muted-text">{area.blurb}</span>
              </div>
              {area.keys.map((key) => {
                const label = PERMISSION_LABEL[key] ?? key
                return (
                  <div key={key} className="perm-row" role="row" data-testid={`admin-perm-row-${key}`}>
                    <span role="cell" className="perm-text">
                      <span className="label">{label}</span>
                      <span className="help-text">{DESCRIPTIONS[key] ?? ''}</span>
                    </span>
                    {(['admin', 'mod', 'trial'] as const).map((role) => (
                      <span key={role} role="cell" className="perm-col">
                        <Guard allowed={isOwner} reason={lockReason}>
                          <input
                            type="checkbox"
                            className="perm-check"
                            data-testid={`admin-perm-${role}-${key}`}
                            aria-label={`${label}, for ${role === 'admin' ? 'admins' : role === 'mod' ? 'mods' : 'trial mods'}`}
                            checked={draft[role].has(key)}
                            disabled={!isOwner || saving}
                            onChange={() => toggle(role, key)}
                          />
                        </Guard>
                      </span>
                    ))}
                  </div>
                )
              })}
            </div>
          ))}

          {ownerOnly.length > 0 && (
            <div className="perm-area perm-area-owner" role="rowgroup" aria-label="Owner only">
              <div className="perm-area-head">
                <h4>Owner only</h4>
                <span className="muted-text">Never granted to admins or mods.</span>
              </div>
              {ownerOnly.map((key) => (
                <div key={key} className="perm-row" role="row" data-testid={`admin-perm-row-${key}`}>
                  <span role="cell" className="perm-text">
                    <span className="label">{PERMISSION_LABEL[key] ?? key}</span>
                    <span className="help-text">{DESCRIPTIONS[key] ?? ''}</span>
                  </span>
                  <span role="cell" className="perm-col">
                    <span className="perm-locked">Owner</span>
                  </span>
                  <span role="cell" className="perm-col">
                    <span className="perm-locked">Owner</span>
                  </span>
                  <span role="cell" className="perm-col">
                    <span className="perm-locked">Owner</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {dirty && (
          <div className="settings-save-bar roles-save-bar" role="region" aria-label="Unsaved role changes" data-testid="admin-roles-bar">
            <span className="save-bar-status">
              <span className="dirty-dot" aria-hidden="true" />
              Unsaved permission changes
            </span>
            <div className="btn-row">
              <button type="button" className="btn" data-testid="admin-roles-discard" onClick={discard} disabled={saving}>
                Discard
              </button>
              <Guard allowed={isOwner} reason={lockReason}>
                <button type="button" className="btn primary" data-testid="admin-roles-save" onClick={() => void save()} disabled={saving}>
                  {saving ? 'Saving...' : 'Save permissions'}
                </button>
              </Guard>
            </div>
          </div>
        )}
      </section>
      )}

      {isOwner && <TransferCard me={me} />}
    </div>
  )
}

/** Owner only: hand the owner role to another account. Needs the target's @username and the owner's password. */
function TransferCard({ me }: { me: Me }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const { notice, ok, fail, setNotice } = useNotice()
  const handle = username.trim().replace(/^@/, '')
  const ready = handle.length > 0 && password.length > 0 && !busy

  const transfer = async () => {
    setNotice(null)
    setBusy(true)
    let target: AdminUser | undefined
    try {
      const found = await adminApi.users(handle, 'all', 1)
      target = found.users.find((u) => u.username.toLowerCase() === handle.toLowerCase())
    } catch (err) {
      fail(err)
      setBusy(false)
      return
    }
    setBusy(false)
    if (!target) {
      setNotice({ ok: false, text: `No account is called @${handle}. Check the spelling.` })
      return
    }
    if (target.id === me.id) {
      setNotice({ ok: false, text: 'That is your own account. Pick another member.' })
      return
    }
    const yes = await confirmDialog({
      title: `Make @${target.username} the owner?`,
      body: 'You become an admin straight away. Taking the owner role back needs the new owner to transfer it to you.',
      confirmLabel: 'Transfer ownership',
      danger: true,
    })
    if (!yes) return
    setBusy(true)
    try {
      await adminV4Api.transferOwner(target.id, password)
      setPassword('')
      setUsername('')
      ok(`@${target.username} is now the owner. You are an admin.`)
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="admin-panel transfer-card danger-zone" aria-labelledby="transfer-title" data-testid="admin-transfer">
      <h3 id="transfer-title">Transfer ownership</h3>
      <p className="help-text">
        The owner role moves to the account you name, and your account becomes an admin. Type the new owner’s @username and
        confirm with your password.
      </p>
      <div className="transfer-grid">
        <label className="field">
          <span className="label">New owner’s @username</span>
          <input
            className="input"
            data-testid="admin-transfer-username"
            autoComplete="off"
            spellCheck={false}
            placeholder="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="label">Your password</span>
          <input
            className="input"
            type="password"
            data-testid="admin-transfer-password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
      </div>
      <Notice notice={notice} />
      <div className="btn-row">
        <button type="button" className="btn danger" data-testid="admin-transfer-owner" disabled={!ready} onClick={() => void transfer()}>
          {busy ? 'Working...' : 'Transfer ownership'}
        </button>
      </div>
    </section>
  )
}
// ---- end v4:CLIENT-ADMIN ----
