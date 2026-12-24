import { requestViewAs } from '../../viewAs'
import { VerifiedTick } from '../VerifiedTick'
import { requestSpectate } from '../../spectate'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { adminApi, adminUx2Api, type AdminUserPatch, type UserFilter } from '../../adminApi'
import { ApiError, errorMessage, req } from '../../api'
import { Avatar } from '../Avatar'
import { RoleBadge } from '../RoleBadge'
import type { AdminUser, BulkUserAction, Flag, Me, UserRole } from '../../types'
import { confirmDialog, toast, useFocusTrap } from '../../ui'
import {
  assignableRoles,
  can,
  canActOn,
  hierarchyReason,
  isOwner,
  ROLE_LABEL,
  ROLE_RANK,
  useSafety,
  type SafetyPolicy,
} from './access'
import { askReason, fmtDate, fmtDateTime, Guard, Notice, Pager, reportError, SeverityChip, useLoader, useNotice } from './shared'
import { ActivitySection, NotesSection, StrikesTimeline } from './ux2/DrawerSections'
import { AdminThemeGrants } from './AdminThemeGrants'
import { GeneralReset } from './GeneralReset'
import { DeviceBan } from './DeviceBan'
import { NameHoldSection, NameScanButton } from './NameHolds' // ---- name holds ----
import { UserCustomRoles } from './UserCustomRoles'
import { CustomRoleBadges } from '../roles/CustomRoleBadges'
import { AdminUserStats } from './AdminUserStats'
import './ux2/ux2.css'

const PAGE_SIZE = 50
const FILTERS: { key: UserFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'banned', label: 'Banned' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'admins', label: 'Admins' },
  { key: 'name_held', label: 'Hidden names' },
  { key: 'name_locked', label: 'Locked names' },
]
const HOUR = 60 * 60 * 1000
const BULK_SUSPEND_HOURS = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '24 hours' },
  { hours: 168, label: '7 days' },
]
const MAX_REASON = 300
const HANDLE_RE = /^[a-zA-Z0-9_]{3,24}$/
const ROLE_ORDER: UserRole[] = ['owner', 'admin', 'mod', 'trial', 'user']
type BulkAction = BulkUserAction | 'role'
interface BulkExtra {
  reason?: string
  hours?: number
  role?: UserRole
}
// ---- v4:CLIENT-ADMIN ----
const ROLE_COPY: Record<UserRole, string> = {
  owner: 'The owner role moves only through Transfer ownership.',
  admin: 'Admins open the admin console and act within the permissions the owner has set.',
  mod: 'Mods moderate within the permissions the owner has set. They cannot change roles.',
  trial: 'Trial mods are on probation with limited powers (report review, hiding messages). Promote to mod or back to user when the owner and admins decide.',
  user: 'They lose access to the admin console at once.',
}
// ---- end v4:CLIENT-ADMIN ----

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** First explanation that applies, or null when every check passes. */
const firstReason = (...reasons: (string | null | undefined | false)[]): string | null => reasons.find((r): r is string => !!r) ?? null

export function UsersTab({ me, onOpenAnalytics, focusUserId, onFocusUserConsumed }: { me: Me; onOpenAnalytics?: (userId: number) => void; focusUserId?: number | null; onFocusUserConsumed?: () => void }) {
  const meId = me.id
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<UserFilter>('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<number | null>(focusUserId ?? null)
  // A deep link (profile card "Open in admin console") opens that person's drawer once.
  useEffect(() => {
    if (focusUserId == null) return
    setSelected(focusUserId)
    onFocusUserConsumed?.()
  }, [focusUserId, onFocusUserConsumed])
  const [checked, setChecked] = useState<Set<number>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [bulkHours, setBulkHours] = useState(24)
  // ---- v4:CLIENT-ADMIN ----
  const policy = useSafety()
  // ---- end v4:CLIENT-ADMIN ----

  // Debounce the search box so each keystroke doesn't hit the server.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(input.trim())
      setPage(1)
    }, 250)
    return () => window.clearTimeout(t)
  }, [input])

  const users = useLoader(() => adminApi.users(q, filter, page), [q, filter, page])
  const rows = users.data?.users ?? []

  // A selection belongs to the page it was made on.
  useEffect(() => setChecked(new Set()), [q, filter, page])

  // ---- v4:CLIENT-ADMIN ----
  /** Only accounts below the actor's role can be selected for bulk work (the server enforces the same rule). */
  const selectable = (u: AdminUser) => canActOn(me, u)
  const selectableIds = rows.filter(selectable).map((r) => r.id)
  const bulkIds = rows.filter((r) => checked.has(r.id) && selectable(r)).map((r) => r.id)
  // ---- end v4:CLIENT-ADMIN ----
  const toggle = (id: number) =>
    setChecked((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allChecked = selectableIds.length > 0 && selectableIds.every((id) => checked.has(id))
  const someChecked = selectableIds.some((id) => checked.has(id))
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(selectableIds))

  const bulkCount = bulkIds.length

  /** One existing per-user call for each bulk action, reusing the same PATCH bodies as the drawer. */
  const bulkCall = (id: number, action: BulkAction, extra: BulkExtra): Promise<unknown> => {
    const reason = extra.reason ? { reason: extra.reason } : {}
    switch (action) {
      case 'ban':
        return adminApi.updateUser(id, { banned: true, banReason: extra.reason ?? '', ...reason })
      case 'unban':
        return adminApi.updateUser(id, { banned: false })
      case 'suspend':
        return adminApi.updateUser(id, { suspendedUntil: Date.now() + (extra.hours ?? 0) * HOUR, ...reason })
      case 'unsuspend':
        return adminApi.updateUser(id, { suspendedUntil: null })
      case 'logout':
        return adminUx2Api.logoutAll(id)
      case 'role':
        return adminApi.updateUser(id, { role: extra.role })
    }
  }

  /** Runs the call for each selected user in turn (not in parallel), showing "Verb n/N..." while it works. */
  const runBulk = async (action: BulkAction, extra: BulkExtra, verb: string) => {
    const ids = bulkIds
    if (ids.length === 0) return
    setBulkBusy(true)
    const failed: number[] = []
    let firstError = ''
    try {
      // D1 budget: everything except role changes goes through the server's one-request bulk endpoint.
      if (action !== 'role') {
        setProgress(`${verb} ${ids.length}...`)
        try { await adminUx2Api.bulkUsers(ids, action, extra) } catch (err) { failed.push(...ids); firstError = errorMessage(err) }
      } else for (let i = 0; i < ids.length; i++) {
        setProgress(`${verb} ${i + 1}/${ids.length}...`)
        try {
          await bulkCall(ids[i], action, extra)
        } catch (err) {
          failed.push(ids[i])
          if (!firstError) firstError = errorMessage(err)
          // A rate limit would fail every call after it too, so stop and count the rest as failed.
          if (err instanceof ApiError && err.status === 429) {
            failed.push(...ids.slice(i + 1))
            break
          }
        }
      }
    } finally {
      setProgress(null)
      setBulkBusy(false)
    }
    const summary = BULK_DONE[action](ids.length - failed.length)
    if (failed.length === 0) toast.success(summary)
    else toast.error(`${summary}, ${failed.length} failed: ${firstError}`)
    // Failed accounts stay selected so the action can be retried on them.
    setChecked(new Set(failed))
    users.reload()
  }

  const bulkBan = async () => {
    const reason = await askReason({
      title: `Ban ${plural(bulkCount, 'user')}`,
      confirmLabel: 'Ban users',
      required: policy.requireReason,
    })
    if (reason === null) return
    await runBulk('ban', { reason }, 'Banning')
  }

  // One dialog for the batch: the reason prompt is the confirmation (it shows the count and the length).
  const bulkSuspend = async () => {
    const label = BULK_SUSPEND_HOURS.find((h) => h.hours === bulkHours)?.label ?? `${bulkHours} hours`
    const reason = await askReason({
      title: `Suspend ${plural(bulkCount, 'user')} for ${label}?`,
      confirmLabel: 'Suspend',
      required: policy.requireReason,
    })
    if (reason === null) return
    await runBulk('suspend', { hours: bulkHours, reason }, 'Suspending')
  }

  const bulkLogout = async () => {
    const yes = await confirmDialog({
      title: `Sign out ${plural(bulkCount, 'user')} everywhere?`,
      body: 'Every device they are signed in on is signed out.',
      confirmLabel: 'Sign out',
      danger: true,
    })
    if (yes) await runBulk('logout', {}, 'Signing out')
  }

  const bulkRole = async (role: UserRole) => {
    const demoting = rows.some((r) => checked.has(r.id) && ROLE_RANK[r.role] > ROLE_RANK[role])
    const yes = await confirmDialog({
      title: `Make ${plural(bulkCount, 'user')} ${ROLE_LABEL[role].toLowerCase()}?`,
      body: ROLE_COPY[role],
      confirmLabel: `Make ${ROLE_LABEL[role].toLowerCase()}`,
      danger: demoting,
    })
    if (yes) await runBulk('role', { role }, 'Changing roles')
  }

  const exportCsv = async () => {
    try {
      await adminUx2Api.downloadCsv(adminUx2Api.usersCsvPath(q, filter), 'sillychat-users.csv')
    } catch (err) {
      reportError(err)
    }
  }

  // ---- v4:CLIENT-ADMIN ----
  // Controls for permissions the account lacks are not rendered at all (owner rule); the remaining guards only explain an empty selection.
  const bulkReason = bulkCount === 0 ? 'Select at least one account below your role.' : null
  const banBulkReason = bulkReason
  const suspendBulkReason = bulkReason
  const logoutBulkReason = bulkReason
  const canBulkBan = can(me, 'ban_users')
  const canBulkSuspend = can(me, 'suspend_users')
  const canBulkLogout = can(me, 'logout_users')
  const bulkRoleOptions = assignableRoles(me.role)
  const canBulkRole = can(me, 'manage_roles') && bulkRoleOptions.length > 0
  const canBulk = canBulkBan || canBulkSuspend || canBulkLogout || canBulkRole
  const canExport = can(me, 'export_data')
  // ---- end v4:CLIENT-ADMIN ----

  return (
    <div className="admin-stack">
      <div className="admin-toolbar">
        <input
          className="input admin-search"
          type="search"
          placeholder="Search name or @username"
          aria-label="Search users"
          data-testid="admin-user-search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <div className="chips" role="group" aria-label="Filter users">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={`filter-chip${filter === f.key ? ' active' : ''}`}
              aria-pressed={filter === f.key}
              data-testid={`admin-user-filter-${f.key}`}
              onClick={() => {
                setFilter(f.key)
                setPage(1)
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
        <NameScanButton me={me} onDone={() => users.reload()} />
        {canExport && (
          <button type="button" className="btn small" data-testid="admin-users-csv" onClick={() => void exportCsv()}>
            Export CSV
          </button>
        )}
      </div>

      {canBulk && checked.size > 0 && (
        <div className="ux2-bulkbar" role="region" aria-label="Bulk actions" data-testid="admin-bulk-bar">
          <span className="ux2-bulkbar-count" data-testid="admin-bulk-count" aria-live="polite">
            {progress ?? `${plural(bulkCount, 'user')} selected`}
          </span>
          {canBulkBan && (<>
          <Guard allowed={!banBulkReason} reason={banBulkReason}>
            <button type="button" className="btn small danger" data-testid="admin-bulk-ban" disabled={bulkBusy} onClick={() => void bulkBan()}>
              Ban...
            </button>
          </Guard>
          <Guard allowed={!banBulkReason} reason={banBulkReason}>
            <button type="button" className="btn small" data-testid="admin-bulk-unban" disabled={bulkBusy} onClick={() => void runBulk('unban', {}, 'Unbanning')}>
              Unban
            </button>
          </Guard>
          </>)}
          {canBulkSuspend && (<>
          <select
            className="input"
            aria-label="Suspension length"
            value={bulkHours}
            data-testid="admin-bulk-hours"
            disabled={!!suspendBulkReason}
            onChange={(e) => setBulkHours(Number(e.target.value))}
          >
            {BULK_SUSPEND_HOURS.map((h) => (
              <option key={h.hours} value={h.hours}>
                {h.label}
              </option>
            ))}
          </select>
          <Guard allowed={!suspendBulkReason} reason={suspendBulkReason}>
            <button type="button" className="btn small" data-testid="admin-bulk-suspend" disabled={bulkBusy} onClick={() => void bulkSuspend()}>
              Suspend
            </button>
          </Guard>
          <Guard allowed={!suspendBulkReason} reason={suspendBulkReason}>
            <button type="button" className="btn small" data-testid="admin-bulk-unsuspend" disabled={bulkBusy} onClick={() => void runBulk('unsuspend', {}, 'Lifting suspensions')}>
              Lift suspension
            </button>
          </Guard>
          </>)}
          {canBulkLogout && (
          <Guard allowed={!logoutBulkReason} reason={logoutBulkReason}>
            <button type="button" className="btn small" data-testid="admin-bulk-logout" disabled={bulkBusy} onClick={() => void bulkLogout()}>
              Sign out everywhere
            </button>
          </Guard>
          )}
          {canBulkRole && (
            <select
              className="input"
              aria-label="Change role of selected users"
              data-testid="admin-bulk-role"
              value=""
              disabled={bulkBusy || !!bulkReason}
              onChange={(e) => void bulkRole(e.target.value as UserRole)}
            >
              <option value="">Change role...</option>
              {bulkRoleOptions.map((r) => (
                <option key={r} value={r}>
                  Make {ROLE_LABEL[r].toLowerCase()}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="btn small ghost" data-testid="admin-bulk-clear" disabled={bulkBusy} onClick={() => setChecked(new Set())}>
            Clear
          </button>
          {bulkCount !== checked.size && (
            <p className="muted-text ux2-bulkbar-note">You are not included in bulk actions on your own account or on accounts at or above your role.</p>
          )}
        </div>
      )}

      {users.error && <div className="form-error">{users.error}</div>}

      <div className="table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th className="ux2-check">
                {canBulk && (
                <input
                  type="checkbox"
                  aria-label="Select all users on this page"
                  data-testid="admin-user-select-all"
                  checked={allChecked}
                  disabled={selectableIds.length === 0}
                  ref={(el) => {
                    if (el) el.indeterminate = someChecked && !allChecked
                  }}
                  onChange={toggleAll}
                />
                )}
              </th>
              <th>User</th>
              <th className="hide-sm">Role</th>
              <th className="num">Strikes</th>
              <th>Status</th>
              <th className="num hide-sm">Messages</th>
              <th className="hide-sm">Last seen</th>
              <th className="hide-sm">Created</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <UserRow
                key={u.id}
                user={u}
                // No row checkbox on your own row, nor at all without a bulk permission.
                isMe={u.id === meId || !canBulk}
                canSelect={selectable(u)}
                selectReason={hierarchyReason(me, u)}
                checked={checked.has(u.id)}
                onToggle={() => toggle(u.id)}
                onOpen={() => setSelected(u.id)}
              />
            ))}
          </tbody>
        </table>
        {users.loading && rows.length === 0 && <p className="muted-text table-empty">Loading users...</p>}
        {!users.loading && rows.length === 0 && !users.error && <p className="muted-text table-empty">No users match.</p>}
      </div>

      <Pager page={page} total={users.data?.total ?? 0} pageSize={PAGE_SIZE} onPage={setPage} />

      {selected !== null && (
        <UserDrawer
          key={selected}
          userId={selected}
          me={me}
          policy={policy}
          onClose={() => setSelected(null)}
          onChanged={() => users.reload()}
          onOpenAnalytics={onOpenAnalytics}
        />
      )}
    </div>
  )
}

const BULK_DONE: Record<BulkAction, (n: number) => string> = {
  ban: (n) => `Banned ${n}`,
  unban: (n) => `Unbanned ${n}`,
  suspend: (n) => `Suspended ${n}`,
  unsuspend: (n) => `Lifted the suspension on ${n}`,
  logout: (n) => `Signed out ${n} everywhere`,
  role: (n) => `Changed the role of ${n}`,
}

function UserRow({
  user: u,
  isMe,
  canSelect,
  selectReason,
  checked,
  onToggle,
  onOpen,
}: {
  user: AdminUser
  isMe: boolean
  canSelect: boolean
  selectReason: string | null
  checked: boolean
  onToggle: () => void
  onOpen: () => void
}) {
  const banned = !!u.bannedAt
  const suspended = !!u.suspendedUntil && u.suspendedUntil > Date.now()
  // Only the row itself opens the drawer; keys pressed on the checkbox belong to the checkbox.
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <tr
      className={`admin-user-row${checked ? ' ux2-row-selected' : ''}`}
      data-testid="admin-user-row"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={onKey}
    >
      <td className="ux2-check" onClick={(e) => e.stopPropagation()}>
        {!isMe && (
          <Guard allowed={canSelect} reason={selectReason}>
            <input
              type="checkbox"
              data-testid="admin-user-select"
              aria-label={`Select @${u.username}`}
              checked={checked}
              onChange={onToggle}
            />
          </Guard>
        )}
      </td>
      <td>
        <div className="user-cell">
          <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={32} />
          <div className="user-cell-text">
            <span className="user-name">{u.displayName}</span>
            <span className="muted-text">@{u.username}</span>
          </div>
        </div>
      </td>
      <td className="hide-sm">
        <VerifiedTick verified={u.verified} /><RoleBadge role={u.role} /> <CustomRoleBadges roles={u.customRoles} max={3} />
      </td>
      <td className="num">{u.strikes}</td>
      <td>
        {banned && <span className="status-chip banned">Banned</span>}
        {!banned && suspended && <span className="status-chip suspended">Suspended</span>}
        {!banned && !suspended && <span className="status-chip ok">Active</span>}
        {u.nameHeldAt != null && <span className="status-chip suspended" data-testid="admin-user-name-held" title="Hidden from everyone until they rename">Hidden name</span>}
        {u.nameLocked && <span className="status-chip" data-testid="admin-user-name-locked" title="Name locked by staff">Name locked</span>}
      </td>
      <td className="num hide-sm">{u.messageCount.toLocaleString()}</td>
      <td className="nowrap hide-sm">{u.lastSeen ? fmtDateTime(u.lastSeen) : 'Never'}</td>
      <td className="nowrap hide-sm">{fmtDate(u.createdAt)}</td>
    </tr>
  )
}

const SUSPEND_PRESETS: { label: string; ms: number }[] = [
  { label: '1 hour', ms: HOUR },
  { label: '24 hours', ms: 24 * HOUR },
  { label: '7 days', ms: 7 * 24 * HOUR },
]

const MIN_HANDLE_HINT = 'Use 3–24 letters, numbers or underscores.'

function UserDrawer({ userId, me, policy, onClose, onChanged, onOpenAnalytics }: { userId: number; me: Me; policy: SafetyPolicy; onClose: () => void; onChanged: () => void; onOpenAnalytics?: (userId: number) => void }) {
  const detail = useLoader(() => adminApi.user(userId), [userId])
  const [user, setUser] = useState<AdminUser | null>(null)
  const [flags, setFlags] = useState<Flag[] | null>(null)
  const [busy, setBusy] = useState(false)
  const { notice, ok, fail, setNotice } = useNotice()

  const [banOpen, setBanOpen] = useState(false)
  const [banReason, setBanReason] = useState('')
  const [customUntil, setCustomUntil] = useState('')
  const [customError, setCustomError] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [deleteName, setDeleteName] = useState('')
  const [deleteReason, setDeleteReason] = useState('')
  // ---- v4:CLIENT-ADMIN ----
  const [editName, setEditName] = useState('')
  const [editHandle, setEditHandle] = useState('')
  const [handleError, setHandleError] = useState<string | null>(null)
  // ---- end v4:CLIENT-ADMIN ----

  const drawerRef = useRef<HTMLElement>(null)
  useFocusTrap(drawerRef, true)

  // Focus moves into the drawer on open and returns to the element that opened it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    drawerRef.current?.querySelector<HTMLElement>('[data-autofocus], button')?.focus()
    return () => opener?.focus?.()
  }, [])

  useEffect(() => {
    if (!detail.data) return
    setUser(detail.data.user)
    setFlags(detail.data.flags)
  }, [detail.data])

  // ---- v4:CLIENT-ADMIN ----
  // Fields follow the account whenever its name or handle changes on the server.
  useEffect(() => {
    if (!user) return
    setEditName(user.displayName)
    setEditHandle(user.username)
    setHandleError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.displayName, user?.username])
  // ---- end v4:CLIENT-ADMIN ----

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const isSelf = userId === me.id

  /**
   * Applies a PATCH and mirrors the server's returned user into the drawer.
   * Resolves to false on failure so the caller can keep what the admin typed.
   */
  const patch = async (body: AdminUserPatch, message: string): Promise<boolean> => {
    setBusy(true)
    setNotice(null)
    try {
      const updated = await adminApi.updateUser(userId, body)
      setUser(updated)
      ok(message)
      onChanged()
      return true
    } catch (err) {
      fail(err)
      return false
    } finally {
      setBusy(false)
    }
  }

  const run = async (fn: () => Promise<void>, message: string): Promise<boolean> => {
    setBusy(true)
    setNotice(null)
    try {
      await fn()
      ok(message)
      onChanged()
      detail.reload()
      return true
    } catch (err) {
      fail(err)
      return false
    } finally {
      setBusy(false)
    }
  }

  // ---- v4:CLIENT-ADMIN ----
  // Owner rule: a control whose permission the account lacks is not rendered at all (no disabled button, no hint).
  // The remaining reasons only cover the target (hierarchy, own account) and its state.
  const canBan = can(me, 'ban_users')
  const canSuspend = can(me, 'suspend_users')
  const canResetStrikes = can(me, 'review_flags')
  const canChangeRole = can(me, 'manage_roles') && assignableRoles(me.role).length > 0
  const canLogout = can(me, 'logout_users')
  const canResetPassword = can(me, 'reset_passwords')
  const canDelete = can(me, 'delete_users') && !(policy.ownerOnlyDelete && !isOwner(me))
  const canEdit = isSelf ? isOwner(me) : can(me, 'edit_users')
  const hier = user ? hierarchyReason(me, user) : null
  const banReasonBlock = hier
  const suspendReasonBlock = hier
  const logoutReasonBlock = hier
  const resetReasonBlock = hier
  const roleReasonBlock = firstReason(
    isSelf && 'You cannot change your own role here. The owner moves ownership under Roles & permissions.',
    hier,
    !!user?.bannedAt && 'Unban the user before changing their role.',
  )
  const deleteReasonBlock = firstReason(isSelf && 'You cannot delete your own account here.', hier)
  const editReasonBlock = isSelf ? null : hier
  // Controls the viewer cannot use on this account are not rendered (no greyed-out buttons): one line says why instead.
  const reach = !hier
  const showModeration = reach && (canBan || canSuspend || (canResetStrikes && (user?.strikes ?? 0) > 0) || (canChangeRole && !roleReasonBlock))

  const name = editName.trim()
  const handle = editHandle.trim()
  const nameError = !name ? 'Enter a display name.' : name.length > 40 ? 'Keep the display name to 40 characters.' : null
  const handleFormatError = !HANDLE_RE.test(handle) ? MIN_HANDLE_HINT : null
  const editDirty = !!user && (name !== user.displayName || handle !== user.username)
  const canSaveProfile = editDirty && !nameError && !handleFormatError && !busy && !editReasonBlock

  const saveProfile = async () => {
    if (!user || !canSaveProfile) return
    const body: AdminUserPatch = {}
    if (name !== user.displayName) body.displayName = name
    if (handle !== user.username) body.username = handle
    setHandleError(null)
    setBusy(true)
    setNotice(null)
    try {
      const updated = await adminApi.updateUser(userId, body)
      setUser(updated)
      ok('Name and handle saved. The change is in the audit log.')
      onChanged()
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setHandleError('That @handle is already taken. Pick another.')
      } else {
        fail(err)
      }
    } finally {
      setBusy(false)
    }
  }

  /** Suspends until a time, asking for a reason first when the safety rule requires one. */
  const suspendUntilWithReason = async (until: number, label: string): Promise<boolean> => {
    if (!user) return false
    let reason: string | undefined
    if (policy.requireReason) {
      const entered = await askReason({ title: `Suspend @${user.username} for ${label}?`, confirmLabel: 'Suspend', required: true })
      if (entered === null) return false
      reason = entered
    }
    return patch({ suspendedUntil: until, ...(reason !== undefined ? { reason } : {}) }, `Suspended until ${fmtDateTime(until)}`)
  }

  const changeRole = async (role: UserRole) => {
    if (!user || role === user.role) return
    const yes = await confirmDialog({
      title: `Change @${user.username} to ${ROLE_LABEL[role].toLowerCase()}?`,
      body: ROLE_COPY[role],
      confirmLabel: `Make ${ROLE_LABEL[role].toLowerCase()}`,
      danger: ROLE_RANK[role] < ROLE_RANK[user.role],
    })
    if (yes) await patch({ role }, `Role changed to ${ROLE_LABEL[role]}`)
  }
  // ---- end v4:CLIENT-ADMIN ----

  const submitBan = async () => {
    const reason = banReason.trim()
    const done = await patch({ banned: true, banReason: reason, ...(reason ? { reason } : {}) }, 'User banned')
    // Only a successful ban closes the form: a failed one keeps the reason for a retry.
    if (done) {
      setBanOpen(false)
      setBanReason('')
    }
  }

  const customSuspend = async () => {
    const ts = new Date(customUntil).getTime()
    if (!customUntil || Number.isNaN(ts) || ts <= Date.now()) {
      setCustomError('Pick a date and time in the future.')
      return
    }
    setCustomError(null)
    const done = await suspendUntilWithReason(ts, fmtDateTime(ts))
    if (done) setCustomUntil('')
  }

  const logoutAll = async () => {
    if (!user) return
    const yes = await confirmDialog({
      title: `Sign @${user.username} out everywhere?`,
      body: 'Every session is ended and their open connections are closed. They will need to sign in again.',
      confirmLabel: 'Log out all sessions',
      danger: true,
    })
    if (yes) await run(() => adminUx2Api.logoutAll(userId), 'Signed out of every session')
  }

  const resetPassword = () =>
    run(async () => {
      await adminApi.resetPassword(userId, newPassword)
      setNewPassword('')
    }, 'Password reset. Existing sessions were signed out.')

  const deleteUser = () =>
    run(async () => {
      await adminApi.deleteUser(userId, deleteReason.trim() || undefined)
      onChanged()
      onClose()
    }, 'User deleted')

  if (detail.error) {
    return (
      <Drawer onClose={onClose} title="User" drawerRef={drawerRef}>
        <div className="form-error">{detail.error}</div>
      </Drawer>
    )
  }
  if (!user) {
    return (
      <Drawer onClose={onClose} title="User" drawerRef={drawerRef}>
        <p className="muted-text">Loading...</p>
      </Drawer>
    )
  }

  const suspended = !!user.suspendedUntil && user.suspendedUntil > Date.now()
  const banned = !!user.bannedAt
  const openFlags = (flags ?? []).filter((f) => f.status === 'open').length
  const reasonRule = policy.requireReason
  const deleteReady = deleteName === user.username && (!reasonRule || deleteReason.trim().length >= 3)
  const assignable = assignableRoles(me.role)
  const toggleVerified = async () => {
    const on = !user.verified
    if (!on && !(await confirmDialog({ title: `Remove ${user.displayName}'s verified tick?`, confirmLabel: 'Remove', danger: true }))) return
    try {
      await req('POST', `/admin/users/${user.id}/verify`, { verified: on })
      toast.success(on ? 'Verified ✓ (renaming removes it)' : 'Verified tick removed')
      onChanged()
      detail.reload()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const banLabel = reasonRule ? 'Ban reason (required, shown in the audit log)' : 'Ban reason (optional, shown in the audit log)'
  const deleteLabel = reasonRule ? 'Reason for deleting (required, kept in the audit log)' : 'Reason for deleting (optional, kept in the audit log)'

  return (
    <Drawer onClose={onClose} title={user.displayName} drawerRef={drawerRef}>
      <div className="drawer-user">
        <Avatar name={user.displayName} color={user.avatarColor} url={user.avatarUrl} size={56} />
        <div>
          <div className="drawer-name">
            {user.displayName}<VerifiedTick verified={user.verified} /> <RoleBadge role={user.role} /> <CustomRoleBadges roles={user.customRoles} />
          </div>
          <div className="muted-text">@{user.username}</div>
        </div>
      </div>
      <div className="btn-row drawer-quickbar">
          {me.role === 'owner' && (
            <button type="button" className="btn small drawer-quick" data-testid="admin-verify-user"
              onClick={() => void toggleVerified()}>
              {user.verified ? 'Remove verified' : 'Verify ✓'}
            </button>
          )}
          {can(me, 'spectate_conversations') && user.id !== me.id && (
            <button type="button" className="btn primary small drawer-quick" data-testid="admin-viewas-user"
              onClick={() => requestViewAs(user.id)}>
              View as {user.displayName}
            </button>
          )}
      </div>

      <dl className="facts">
        <div>
          <dt>Status</dt>
          <dd>
            {banned ? `Banned${user.banReason ? `: ${user.banReason}` : ''}` : suspended ? `Suspended until ${fmtDateTime(user.suspendedUntil)}` : 'Active'}
          </dd>
        </div>
      </dl>

      <Notice notice={notice} />

      {hier && !isSelf && <p className="muted-text" data-testid="admin-user-reach">{hier} Only viewing is possible.</p>}
      {showModeration && (
      <section className="drawer-section" aria-labelledby="ux2-mod-h">
        <h4 id="ux2-mod-h">Moderation</h4>
        <div className="action-grid">
          {!canBan ? null : banned ? (
            <Guard allowed={!banReasonBlock} reason={banReasonBlock}>
              <button type="button" className="btn" data-testid="admin-unban" disabled={busy} onClick={() => void patch({ banned: false }, 'User unbanned')}>
                Unban
              </button>
            </Guard>
          ) : (
            <Guard allowed={!banReasonBlock} reason={banReasonBlock}>
              <button type="button" className="btn danger" data-testid="admin-ban" disabled={busy} onClick={() => setBanOpen((o) => !o)} aria-expanded={banOpen}>
                Ban...
              </button>
            </Guard>
          )}
          {canSuspend && suspended ? (
            <Guard allowed={!suspendReasonBlock} reason={suspendReasonBlock}>
              <button type="button" className="btn" disabled={busy} onClick={() => void patch({ suspendedUntil: null }, 'Suspension lifted')}>
                Lift suspension
              </button>
            </Guard>
          ) : null}
          {canResetStrikes && user.strikes > 0 && (
          <Guard allowed={!hier && user.strikes > 0} reason={hier ?? 'This account has no strikes to reset.'}>
            <button type="button" className="btn" disabled={busy} onClick={() => void patch({ resetStrikes: true }, 'Strikes reset')}>
              Reset strikes
            </button>
          </Guard>
          )}
        </div>

        {/* ---- v4:CLIENT-ADMIN ---- role select, limited to roles the actor may assign */}
        {canChangeRole && !roleReasonBlock && (
        <div className="field role-field">
          <span className="label" id="ux2-role-h">
            Role
          </span>
          <Guard allowed={!roleReasonBlock} reason={roleReasonBlock}>
            <select
              className="input role-select"
              data-testid="admin-role-select"
              aria-labelledby="ux2-role-h"
              value={user.role}
              disabled={busy}
              onChange={(e) => void changeRole(e.target.value as UserRole)}
            >
              {ROLE_ORDER.map((r) => {
                const choosable = r === user.role || assignable.includes(r)
                return (
                  <option key={r} value={r} disabled={!choosable}>
                    {ROLE_LABEL[r]}
                    {!choosable && r !== user.role ? ' (not yours to assign)' : ''}
                  </option>
                )
              })}
            </select>
          </Guard>
          <span className="help-text">Only roles below your own can be assigned.</span>
        </div>
        )}
        {/* ---- end v4:CLIENT-ADMIN ---- */}

        {canBan && banOpen && !banned && (
          <div className="inline-panel">
            <label className="field">
              <span className="label">{banLabel}</span>
              <input className="input" value={banReason} maxLength={MAX_REASON} data-autofocus onChange={(e) => setBanReason(e.target.value)} />
            </label>
            <div className="ux2-counter">
              {banReason.length} / {MAX_REASON}
              {reasonRule && banReason.trim().length < 3 && <span> · at least 3 characters</span>}
            </div>
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => setBanOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn danger"
                data-testid="admin-ban-submit"
                disabled={busy || (reasonRule && banReason.trim().length < 3)}
                onClick={() => void submitBan()}
              >
                Ban user
              </button>
            </div>
          </div>
        )}

        {canSuspend && !banned && (
          <div className="field">
            <span className="label">Suspend</span>
            <div className="btn-row">
              {SUSPEND_PRESETS.map((p) => (
                <Guard key={p.label} allowed={!suspendReasonBlock} reason={suspendReasonBlock}>
                  <button type="button" className="btn small" disabled={busy} onClick={() => void suspendUntilWithReason(Date.now() + p.ms, p.label)}>
                    {p.label}
                  </button>
                </Guard>
              ))}
            </div>
            <div className="inline-form">
              <Guard allowed={!suspendReasonBlock} reason={suspendReasonBlock}>
                <input
                  className="input"
                  type="datetime-local"
                  aria-label="Suspend until"
                  aria-invalid={!!customError}
                  value={customUntil}
                  onChange={(e) => {
                    setCustomUntil(e.target.value)
                    setCustomError(null)
                  }}
                />
              </Guard>
              <Guard allowed={!suspendReasonBlock} reason={suspendReasonBlock}>
                <button type="button" className="btn small" disabled={busy || !customUntil} onClick={() => void customSuspend()}>
                  Suspend until
                </button>
              </Guard>
            </div>
            {customError && (
              <p className="ux2-field-error" role="alert">
                {customError}
              </p>
            )}
          </div>
        )}
      </section>
      )}

      <DeviceBan me={me} user={user} />
      <NameHoldSection me={me} user={user} onChanged={() => { onChanged(); detail.reload() }} />

      <ActivitySection user={user} conversationCount={detail.data?.conversations.length ?? 0} openFlags={openFlags} />

      {/* ---- v4:CLIENT-ADMIN ---- inline name and @handle edit */}
      {canEdit && !editReasonBlock && (
      <section className="drawer-section" aria-labelledby="ux2-edit-h" data-testid="admin-user-edit">
        <h4 id="ux2-edit-h">Name and @handle</h4>
        
        {editReasonBlock && <p className="muted-text">{editReasonBlock}</p>}
        <div className="edit-grid">
          <label className="field">
            <span className="label">Display name</span>
            <input
              className="input"
              data-testid="admin-user-edit-name"
              maxLength={40}
              value={editName}
              disabled={!!editReasonBlock || busy}
              aria-invalid={!!nameError || undefined}
              onChange={(e) => setEditName(e.target.value)}
            />
            {editName.length > 0 && nameError ? (
              <span className="ux2-field-error">{nameError}</span>
            ) : (
              <span className="help-text">1 to 40 characters.</span>
            )}
          </label>
          <label className="field">
            <span className="label">@handle</span>
            <input
              className="input"
              data-testid="admin-user-edit-username"
              maxLength={24}
              autoComplete="off"
              spellCheck={false}
              value={editHandle}
              disabled={!!editReasonBlock || busy}
              aria-invalid={!!handleError || (editHandle.length > 0 && !!handleFormatError) || undefined}
              aria-describedby="ux2-handle-hint"
              onChange={(e) => {
                setEditHandle(e.target.value)
                setHandleError(null)
              }}
            />
            <span id="ux2-handle-hint" className="help-text">
              {MIN_HANDLE_HINT} Unique, ignoring case.
            </span>
            {handleError ? (
              <span className="ux2-field-error" role="alert">
                {handleError}
              </span>
            ) : editHandle.length > 0 && handleFormatError ? (
              <span className="ux2-field-error">{handleFormatError}</span>
            ) : null}
          </label>
        </div>
        <p className="help-text">Changes are recorded in the audit log under this account.</p>
        <Guard allowed={!editReasonBlock} reason={editReasonBlock}>
          <button
            type="button"
            className="btn primary"
            data-testid="admin-user-edit-save"
            disabled={!canSaveProfile}
            onClick={() => void saveProfile()}
          >
            {busy ? 'Saving...' : 'Save name and handle'}
          </button>
        </Guard>
      </section>
      )}
      {/* ---- end v4:CLIENT-ADMIN ---- */}

      <UserCustomRoles me={me} user={user} onChanged={() => { onChanged(); detail.reload() }} />

      <StrikesTimeline flags={flags} strikes={user.strikes} />

      <AdminUserStats me={me} userId={user.id} onOpenFull={onOpenAnalytics ? () => { onClose(); onOpenAnalytics(user.id) } : undefined} />
      <AdminThemeGrants me={me} user={user} />
      <GeneralReset me={me} user={user} />

      <NotesSection
        userId={userId}
        onChanged={() => undefined}
        canWarn={canSuspend && reach}
        warnReason={hier}
      />

      <details className="drawer-section drawer-fold" open={openFlags > 0}>
        <summary><h4>Flags ({flags?.length ?? 0})</h4></summary>
        
        {flags && flags.length === 0 && <p className="muted-text">No flags on this account.</p>}
        <ul className="flag-mini-list">
          {flags?.map((f) => (
            <li key={f.id}>
              <SeverityChip severity={f.severity} />
              <span className={`status-chip flag-${f.status}`}>{f.status}</span>
              <span className="flag-mini-text">{f.reason || f.categories.join(', ') || 'No reason'}</span>
              <span className="muted-text">{fmtDateTime(f.createdAt)}</span>
            </li>
          ))}
        </ul>
      </details>

      {detail.data && detail.data.conversations.length > 0 && (
        <details className="drawer-section drawer-fold">
        <summary><h4>Conversations</h4></summary>
          
          <ul className="flag-mini-list">
            {detail.data.conversations.map((c) => (
              <li key={c.id}>
                <span>{c.name ?? (c.type === 'dm' ? 'Direct message' : 'Group')}</span>
                <span className="muted-text">{c.memberCount} members</span>
                {can(me, 'spectate_conversations') && (
                  <button type="button" className="btn small" data-testid={`admin-viewas-${c.id}`}
                    onClick={() => requestSpectate({ conversationId: c.id, reason: `View as user #${user.id}` })}>
                    Open
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {canLogout && reach && (
      <details className="drawer-section drawer-fold">
        <summary><h4>Sessions</h4></summary>
        
        <p className="muted-text">Signs the user out on every device and closes their open connections.</p>
        <Guard allowed={!logoutReasonBlock} reason={logoutReasonBlock}>
          <button type="button" className="btn" data-testid="admin-logout-all" disabled={busy} onClick={() => void logoutAll()}>
            Log out all sessions
          </button>
        </Guard>
      </details>
      )}

      {canResetPassword && reach && (
      <details className="drawer-section drawer-fold">
        <summary><h4>Reset password</h4></summary>
        
        <div className="inline-form">
          <Guard allowed={!resetReasonBlock} reason={resetReasonBlock}>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder="New password (8+ characters)"
              aria-label="New password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </Guard>
          <Guard allowed={!resetReasonBlock} reason={resetReasonBlock}>
            <button type="button" className="btn" disabled={busy || newPassword.length < 8} onClick={() => void resetPassword()}>
              Reset
            </button>
          </Guard>
        </div>
        {newPassword.length > 0 && newPassword.length < 8 && <p className="ux2-field-error">Use at least 8 characters.</p>}
      </details>
      )}

      {canDelete && !deleteReasonBlock && (
      <details className="drawer-section drawer-fold danger-zone">
        <summary><h4>Delete account</h4></summary>
        
        <p className="muted-text">Signs them out and hides everything right away. Staff can bring the account back for 7 days, then it is erased.</p>
        {/* ---- v4:CLIENT-ADMIN ---- */}
        {deleteReasonBlock && <p className="muted-text">{deleteReasonBlock}</p>}
        <div className="delete-grid">
            <label className="field">
              <span className="label">
                Type <code>{user.username}</code> to confirm
              </span>
              <input
                className="input"
                aria-label="Type username to confirm deletion"
                value={deleteName}
                onChange={(e) => setDeleteName(e.target.value)}
                disabled={!!deleteReasonBlock}
              />
            </label>
            <label className="field">
              <span className="label">{deleteLabel}</span>
              <input
                className="input"
                aria-label="Reason for deleting"
                data-testid="admin-delete-reason"
                maxLength={MAX_REASON}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                disabled={!!deleteReasonBlock}
              />
            </label>
          <button type="button" className="btn danger" data-testid="admin-delete-user" disabled={busy || !deleteReady || !!deleteReasonBlock} onClick={() => void deleteUser()}>
            Delete
          </button>
        </div>
        {/* ---- end v4:CLIENT-ADMIN ---- */}
      </details>
      )}
    </Drawer>
  )
}

function Drawer({
  title,
  onClose,
  drawerRef,
  children,
}: {
  title: string
  onClose: () => void
  drawerRef: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  return (
    <div className="admin-drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside ref={drawerRef} className="admin-drawer" role="dialog" aria-modal="true" aria-label={title} data-testid="admin-user-drawer">
        <header className="drawer-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  )
}
