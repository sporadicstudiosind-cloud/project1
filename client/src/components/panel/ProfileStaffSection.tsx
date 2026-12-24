import { requestViewAs, viewAsActive } from '../../viewAs'
import { useCallback, useEffect, useState } from 'react'
import { adminApi, adminUx2Api } from '../../adminApi'
import { api, ApiError, errorMessage, req } from '../../api'
import type { AdminUser, Conversation, Me, StaffActionsResponse, UserProfile, UserRole } from '../../types'
import { confirmDialog, promptDialog, toast } from '../../ui'
import { can, ROLE_LABEL } from '../admin/access'
import { askReason, fmtDateTime } from '../admin/shared'
import { UserCustomRoles } from '../admin/UserCustomRoles'
import { canRemoveMember, removeGroupMember } from './panelActions'
import { dispatchOpenAdmin } from './panelEvents'

/**
 * Profile card "Staff" section: the site actions the viewer may take on this person, as returned by
 * GET /api/users/:id/staff-actions (the same permission and hierarchy checks as the admin endpoints these buttons
 * call, so nothing offered here is refused for lack of rights). Every destructive action asks first, and the card
 * reloads afterwards. "Open in admin console" is shown to anyone who can view users. The whole section is hidden when
 * the server says the viewer may not see this person's staff data (visible: false: mods and custom-role holders see
 * plain users only, admins see mods and users, the owner sees everyone).
 */

const SUSPEND_OPTIONS: { hours: number; label: string }[] = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '24 hours' },
  { hours: 24 * 7, label: '7 days' },
  { hours: 24 * 30, label: '30 days' },
]

const HANDLE_RE = /^[a-zA-Z0-9_]{3,24}$/

interface Props {
  user: UserProfile
  me: Me
  /** Re-read the profile (name, roles) after a change. */
  onChanged: () => void
  /** The card is closing (for example the admin console is opening). */
  onClose: () => void
}

export function ProfileStaffSection({ user, me, onChanged, onClose }: Props) {
  const [data, setData] = useState<StaffActionsResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [rolesOpen, setRolesOpen] = useState(false)
  const [seq, setSeq] = useState(0)

  useEffect(() => {
    let cancelled = false
    api
      .staffActions(user.id)
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .catch(() => {
        // Not allowed or unavailable: hide the section quietly (no toast).
        if (!cancelled) setData({ actions: [], visible: false })
      })
    return () => {
      cancelled = true
    }
  }, [user.id, seq])

  const reload = useCallback(() => {
    setSeq((n) => n + 1)
    onChanged()
  }, [onChanged])

  const actions = data?.actions ?? []
  const has = (a: StaffActionsResponse['actions'][number]) => actions.includes(a)
  const target = data?.target
  const openAdmin = can(me, 'view_users')
  // Staff data on someone the viewer may not see (an admin/mod/owner above them): no section at all.
  if (!data || data.visible === false || (actions.length === 0 && !openAdmin)) return null

  const handle = `@${user.username}`
  const requireReason = !!data.requireReason
  const suspended = !!target?.suspendedUntil && target.suspendedUntil > Date.now()
  const banned = !!target?.bannedAt

  /** Runs one admin call; toasts the result and refreshes the card. */
  const run = async (fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    setBusy(true)
    try {
      await fn()
      toast.success(done)
      reload()
      return true
    } catch (err) {
      toast.error(errorMessage(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const suspend = async (hours: number, label: string) => {
    const reason = await askReason({ title: `Suspend ${handle} for ${label}?`, confirmLabel: 'Suspend', required: requireReason })
    if (reason === null) return
    const until = Date.now() + hours * 3600e3
    await run(() => adminApi.updateUser(user.id, { suspendedUntil: until, ...(reason ? { reason } : {}) }), `Suspended until ${fmtDateTime(until)}`)
  }

  const liftSuspension = async () => {
    const ok = await confirmDialog({ title: `Lift ${handle}'s suspension?`, body: 'They can post again right away.', confirmLabel: 'Lift suspension' })
    if (ok) await run(() => adminApi.updateUser(user.id, { suspendedUntil: null }), 'Suspension lifted')
  }

  const ban = async () => {
    const reason = await askReason({ title: `Ban ${handle}?`, confirmLabel: 'Ban', required: requireReason })
    if (reason === null) return
    await run(() => adminApi.updateUser(user.id, { banned: true, banReason: reason, ...(reason ? { reason } : {}) }), `${handle} banned`)
  }

  const unban = async () => {
    const ok = await confirmDialog({ title: `Unban ${handle}?`, body: 'They can sign in again.', confirmLabel: 'Unban' })
    if (ok) await run(() => adminApi.updateUser(user.id, { banned: false }), `${handle} unbanned`)
  }

  const logout = async () => {
    const ok = await confirmDialog({
      title: `Sign ${handle} out everywhere?`,
      body: 'Every session ends and open connections close. They will need to sign in again.',
      confirmLabel: 'Sign out everywhere',
      danger: true,
    })
    if (ok) await run(() => adminUx2Api.logoutAll(user.id), 'Signed out of every device')
  }

  const resetPassword = async () => {
    for (;;) {
      const value = await promptDialog({
        title: `Reset ${handle}'s password?`,
        label: 'New password (at least 8 characters). Their sessions end.',
        confirmLabel: 'Reset password',
        testid: 'staff-new-password',
        maxLength: 128,
      })
      if (value === null) return
      if (value.length >= 8) {
        await run(() => adminApi.resetPassword(user.id, value), 'Password reset. Their sessions were signed out.')
        return
      }
      toast.error('Use at least 8 characters.')
    }
  }

  const edit = async () => {
    const name = await promptDialog({ title: `Edit ${handle}`, label: 'Display name', initial: user.displayName, maxLength: 40, confirmLabel: 'Next' })
    if (name === null) return
    let nextHandle: string | null = user.username
    for (;;) {
      nextHandle = await promptDialog({ title: `Edit ${handle}`, label: '@handle (3–24 letters, numbers or underscores)', initial: nextHandle ?? user.username, maxLength: 24, confirmLabel: 'Save' })
      if (nextHandle === null) return
      if (HANDLE_RE.test(nextHandle.trim())) break
      toast.error('Use 3–24 letters, numbers or underscores.')
    }
    const patch: { displayName?: string; username?: string } = {}
    if (name.trim() && name.trim() !== user.displayName) patch.displayName = name.trim()
    if (nextHandle.trim() !== user.username) patch.username = nextHandle.trim()
    if (!Object.keys(patch).length) return
    setBusy(true)
    try {
      await adminApi.updateUser(user.id, patch)
      toast.success('Name and handle saved')
      reload()
    } catch (err) {
      toast.error(err instanceof ApiError && err.status === 409 ? 'That @handle is already taken.' : errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const changeRole = async (role: UserRole) => {
    if (!target || role === target.role) return
    const ok = await confirmDialog({
      title: `Make ${handle} ${ROLE_LABEL[role].toLowerCase()}?`,
      body: role === 'user' ? 'They lose staff access at once.' : 'They act within the permissions the owner has set for that role.',
      confirmLabel: `Make ${ROLE_LABEL[role].toLowerCase()}`,
      danger: (['owner', 'admin', 'mod', 'trial', 'user'] as UserRole[]).indexOf(role) > (['owner', 'admin', 'mod', 'trial', 'user'] as UserRole[]).indexOf(target.role),
    })
    if (ok) await run(() => adminApi.updateUser(user.id, { role }), `Role changed to ${ROLE_LABEL[role]}`)
  }

  const restoreGeneral = async () => {
    const ok = await confirmDialog({ title: `Restore #general for ${handle}?`, body: 'It comes back in their sidebar with mention notifications.', confirmLabel: 'Restore #general' })
    if (ok) await run(() => req('POST', `/admin/users/${user.id}/general/reset`), '#general restored')
  }

  // ---- name holds ---- lock / unlock the display name and @handle (lock_names)
  const toggleNameLock = async () => {
    const locked = !target?.nameLocked
    await run(() => req('POST', `/admin/users/${user.id}/name-lock`, { locked }), locked ? 'Name locked' : 'Name unlocked')
  }

  const roleChoices = (data.assignableRoles ?? []).filter((r) => r !== target?.role)

  return (
    <section className="pc-section pc-staff" aria-label="Staff actions" data-testid="profile-staff">
      <div className="pc-section-title">
        Staff
        {target && (banned || suspended || target.role !== 'user') && (
          <span className="pc-staff-state" data-testid="profile-staff-state">
            {' · '}
            {banned ? 'Banned' : suspended ? `Suspended until ${fmtDateTime(target.suspendedUntil)}` : ROLE_LABEL[target.role]}
          </span>
        )}
      </div>
      <div className="pc-staff-actions">
        {can(me, 'view_conversations') && can(me, 'spectate_conversations') && document.querySelector('.nx-root') && (
          <button type="button" className="btn ghost small" data-testid="staff-watch" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent('sillychat:watch-picker', { detail: { id: user.id, username: user.username, name: user.displayName } })) }}>
            Watch their chats
          </button>
        )}
        {can(me, 'spectate_conversations') && !viewAsActive() && (
          <button type="button" className="btn ghost small" data-testid="staff-viewas" onClick={() => { onClose(); requestViewAs(user.id) }}>
            View as {user.displayName}
          </button>
        )}
        {has('suspend') &&
          (suspended ? (
            <button type="button" className="btn ghost small" data-testid="staff-unsuspend" disabled={busy} onClick={() => void liftSuspension()}>
              Lift suspension
            </button>
          ) : (
            <select
              className="input pc-staff-select"
              data-testid="staff-suspend"
              aria-label={`Suspend ${handle} for`}
              value=""
              disabled={busy}
              onChange={(e) => {
                const opt = SUSPEND_OPTIONS.find((o) => String(o.hours) === e.target.value)
                if (opt) void suspend(opt.hours, opt.label)
              }}
            >
              <option value="">Suspend…</option>
              {SUSPEND_OPTIONS.map((o) => (
                <option key={o.hours} value={o.hours}>
                  {o.label}
                </option>
              ))}
            </select>
          ))}
        {has('ban') &&
          (banned ? (
            <button type="button" className="btn ghost small" data-testid="staff-unban" disabled={busy} onClick={() => void unban()}>
              Unban
            </button>
          ) : (
            <button type="button" className="btn danger small" data-testid="staff-ban" disabled={busy} onClick={() => void ban()}>
              Ban
            </button>
          ))}
        {has('logout') && (
          <button type="button" className="btn ghost small" data-testid="staff-logout" disabled={busy} onClick={() => void logout()}>
            Sign out everywhere
          </button>
        )}
        {has('reset_password') && (
          <button type="button" className="btn ghost small" data-testid="staff-reset-password" disabled={busy} onClick={() => void resetPassword()}>
            Reset password
          </button>
        )}
        {has('edit') && (
          <button type="button" className="btn ghost small" data-testid="staff-edit" disabled={busy} onClick={() => void edit()}>
            Edit name
          </button>
        )}
        {has('change_role') && roleChoices.length > 0 && (
          <select
            className="input pc-staff-select"
            data-testid="staff-role"
            aria-label={`Change ${handle}'s role`}
            value=""
            disabled={busy}
            onChange={(e) => void changeRole(e.target.value as UserRole)}
          >
            <option value="">Role: {target ? ROLE_LABEL[target.role] : '…'}</option>
            {roleChoices.map((r) => (
              <option key={r} value={r}>
                Make {ROLE_LABEL[r].toLowerCase()}
              </option>
            ))}
          </select>
        )}
        {has('custom_roles') && (
          <button
            type="button"
            className="btn ghost small"
            data-testid="staff-custom-roles"
            aria-expanded={rolesOpen}
            disabled={busy}
            onClick={() => setRolesOpen((v) => !v)}
          >
            Custom roles
          </button>
        )}
        {has('restore_general') && (
          <button type="button" className="btn ghost small" data-testid="staff-restore-general" disabled={busy} onClick={() => void restoreGeneral()}>
            Restore #general
          </button>
        )}
        {has('lock_name') && (
          <button type="button" className="btn ghost small" data-testid="staff-lock-name" disabled={busy} onClick={() => void toggleNameLock()}>
            {target?.nameLocked ? 'Unlock name' : 'Lock name'}
          </button>
        )}
        {openAdmin && (
          <button
            type="button"
            className="btn ghost small"
            data-testid="staff-open-admin"
            onClick={() => {
              onClose()
              dispatchOpenAdmin({ userId: user.id })
            }}
          >
            Open in admin console
          </button>
        )}
      </div>
      {rolesOpen && has('custom_roles') && target && (
        <div className="pc-staff-roles">
          <UserCustomRoles
            me={me}
            user={{ ...user, role: target.role } as unknown as AdminUser}
            onChanged={() => reload()}
          />
        </div>
      )}
    </section>
  )
}

/**
 * Profile card "Group" section: the open group's own powers over this member (group owner/admin removing a member),
 * shown when the card is opened while that group is the active chat. Not gated by site permissions.
 */
export function ProfileGroupSection({ conv, meId, userId, onDone }: { conv: Conversation | undefined; meId: number; userId: number; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const member = conv?.members.find((m) => m.id === userId)
  if (!conv || !member || !canRemoveMember(conv, meId, member)) return null
  return (
    <section className="pc-section pc-staff" aria-label={`Group: ${conv.name ?? 'Group'}`} data-testid="profile-group-actions">
      <div className="pc-section-title">In {conv.name ?? 'this group'}</div>
      <div className="pc-staff-actions">
        <button
          type="button"
          className="btn danger small"
          data-testid="profile-group-remove"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            const removed = await removeGroupMember(conv, member)
            setBusy(false)
            if (removed) onDone()
          }}
        >
          Remove from group
        </button>
      </div>
    </section>
  )
}
