import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { adminApi, adminUx2Api, type AdminUserPatch, type UserFilter } from '../../adminApi'
import { errorMessage } from '../../api'
import { Avatar } from '../Avatar'
import type { AdminUser, BulkUserAction, Flag } from '../../types'
import { confirmDialog, promptDialog, toast, useFocusTrap } from '../../ui'
import { fmtDate, fmtDateTime, Notice, Pager, RoleBadge, SeverityChip, useLoader, useNotice } from './shared'
import { ActivitySection, NotesSection, StrikesTimeline } from './ux2/DrawerSections'
import './ux2/ux2.css'

const PAGE_SIZE = 50
const FILTERS: { key: UserFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'banned', label: 'Banned' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'admins', label: 'Admins' },
]
const HOUR = 60 * 60 * 1000
const BULK_SUSPEND_HOURS = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '24 hours' },
  { hours: 168, label: '7 days' },
]
const MAX_REASON = 300

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

export function UsersTab({ meId }: { meId: number }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<UserFilter>('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<number | null>(null)
  const [checked, setChecked] = useState<Set<number>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkHours, setBulkHours] = useState(24)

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

  const toggle = (id: number) =>
    setChecked((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const selectable = rows.map((r) => r.id).filter((id) => id !== meId)
  const allChecked = selectable.length > 0 && selectable.every((id) => checked.has(id))
  const someChecked = selectable.some((id) => checked.has(id))
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(selectable))

  const bulkIds = [...checked].filter((id) => id !== meId)
  const bulkCount = bulkIds.length

  const runBulk = async (action: BulkUserAction, extra: { reason?: string; hours?: number } = {}) => {
    if (bulkCount === 0) return
    setBulkBusy(true)
    try {
      await adminUx2Api.bulkUsers(bulkIds, action, extra)
      toast.success(BULK_DONE[action](bulkCount))
      setChecked(new Set())
      users.reload()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBulkBusy(false)
    }
  }

  const bulkBan = async () => {
    const reason = await promptDialog({
      title: `Ban ${plural(bulkCount, 'user')}`,
      label: 'Ban reason (optional, shown in the audit log)',
      confirmLabel: 'Ban users',
      placeholder: 'For example: repeated spam',
    })
    if (reason === null) return
    await runBulk('ban', { reason: reason.trim().slice(0, MAX_REASON) })
  }

  const bulkSuspend = async () => {
    const label = BULK_SUSPEND_HOURS.find((h) => h.hours === bulkHours)?.label ?? `${bulkHours} hours`
    const yes = await confirmDialog({
      title: `Suspend ${plural(bulkCount, 'user')} for ${label}?`,
      body: 'Suspended users cannot send messages until the suspension ends.',
      confirmLabel: 'Suspend',
      danger: true,
    })
    if (yes) await runBulk('suspend', { hours: bulkHours })
  }

  const bulkLogout = async () => {
    const yes = await confirmDialog({
      title: `Sign out ${plural(bulkCount, 'user')} everywhere?`,
      body: 'Every device they are signed in on is signed out.',
      confirmLabel: 'Sign out',
      danger: true,
    })
    if (yes) await runBulk('logout')
  }

  const exportCsv = async () => {
    try {
      await adminUx2Api.downloadCsv(adminUx2Api.usersCsvPath(q, filter), 'sillychat-users.csv')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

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
        <button type="button" className="btn small" data-testid="admin-users-csv" onClick={() => void exportCsv()}>
          Export CSV
        </button>
      </div>

      {checked.size > 0 && (
        <div className="ux2-bulkbar" role="region" aria-label="Bulk actions" data-testid="admin-bulk-bar">
          <span className="ux2-bulkbar-count" data-testid="admin-bulk-count">
            {plural(bulkCount, 'user')} selected
          </span>
          <button type="button" className="btn small danger" data-testid="admin-bulk-ban" disabled={bulkBusy || bulkCount === 0} onClick={() => void bulkBan()}>
            Ban...
          </button>
          <button type="button" className="btn small" data-testid="admin-bulk-unban" disabled={bulkBusy || bulkCount === 0} onClick={() => void runBulk('unban')}>
            Unban
          </button>
          <select
            className="input"
            aria-label="Suspension length"
            value={bulkHours}
            data-testid="admin-bulk-hours"
            onChange={(e) => setBulkHours(Number(e.target.value))}
          >
            {BULK_SUSPEND_HOURS.map((h) => (
              <option key={h.hours} value={h.hours}>
                {h.label}
              </option>
            ))}
          </select>
          <button type="button" className="btn small" data-testid="admin-bulk-suspend" disabled={bulkBusy || bulkCount === 0} onClick={() => void bulkSuspend()}>
            Suspend
          </button>
          <button type="button" className="btn small" data-testid="admin-bulk-unsuspend" disabled={bulkBusy || bulkCount === 0} onClick={() => void runBulk('unsuspend')}>
            Lift suspension
          </button>
          <button type="button" className="btn small" data-testid="admin-bulk-logout" disabled={bulkBusy || bulkCount === 0} onClick={() => void bulkLogout()}>
            Sign out everywhere
          </button>
          <button type="button" className="btn small ghost" data-testid="admin-bulk-clear" onClick={() => setChecked(new Set())}>
            Clear
          </button>
          {bulkCount !== checked.size && <p className="muted-text ux2-bulkbar-note">You are not included in bulk actions on your own account.</p>}
        </div>
      )}

      {users.error && <div className="form-error">{users.error}</div>}

      <div className="table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th className="ux2-check">
                <input
                  type="checkbox"
                  aria-label="Select all users on this page"
                  data-testid="admin-user-select-all"
                  checked={allChecked}
                  disabled={selectable.length === 0}
                  ref={(el) => {
                    if (el) el.indeterminate = someChecked && !allChecked
                  }}
                  onChange={toggleAll}
                />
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
                isMe={u.id === meId}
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
          meId={meId}
          onClose={() => setSelected(null)}
          onChanged={() => users.reload()}
        />
      )}
    </div>
  )
}

const BULK_DONE: Record<BulkUserAction, (n: number) => string> = {
  ban: (n) => `Banned ${plural(n, 'user')}`,
  unban: (n) => `Unbanned ${plural(n, 'user')}`,
  suspend: (n) => `Suspended ${plural(n, 'user')}`,
  unsuspend: (n) => `Lifted the suspension on ${plural(n, 'user')}`,
  logout: (n) => `Signed out ${plural(n, 'user')} everywhere`,
}

function UserRow({
  user: u,
  isMe,
  checked,
  onToggle,
  onOpen,
}: {
  user: AdminUser
  isMe: boolean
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
          <input
            type="checkbox"
            data-testid="admin-user-select"
            aria-label={`Select @${u.username}`}
            checked={checked}
            onChange={onToggle}
          />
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
        <RoleBadge role={u.role} />
      </td>
      <td className="num">{u.strikes}</td>
      <td>
        {banned && <span className="status-chip banned">Banned</span>}
        {!banned && suspended && <span className="status-chip suspended">Suspended</span>}
        {!banned && !suspended && <span className="status-chip ok">Active</span>}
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

function UserDrawer({ userId, meId, onClose, onChanged }: { userId: number; meId: number; onClose: () => void; onChanged: () => void }) {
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

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const isSelf = userId === meId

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

  const suspendUntil = (until: number | null, message: string) => patch({ suspendedUntil: until }, message)

  const submitBan = async () => {
    const reason = banReason.trim()
    const done = await patch({ banned: true, banReason: reason }, 'User banned')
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
    const done = await suspendUntil(ts, `Suspended until ${fmtDateTime(ts)}`)
    if (done) setCustomUntil('')
  }

  const changeRole = async (role: 'user' | 'admin') => {
    if (!user) return
    const promote = role === 'admin'
    const yes = await confirmDialog({
      title: promote ? `Make @${user.username} an admin?` : `Demote @${user.username} to a regular user?`,
      body: promote ? 'Admins can read every conversation and moderate content.' : 'They lose access to the admin console at once.',
      confirmLabel: promote ? 'Make admin' : 'Demote',
      danger: true,
    })
    if (yes) await patch({ role }, promote ? 'Promoted to admin' : 'Demoted to user')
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
      await adminApi.deleteUser(userId)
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

  return (
    <Drawer onClose={onClose} title={user.displayName} drawerRef={drawerRef}>
      <div className="drawer-user">
        <Avatar name={user.displayName} color={user.avatarColor} url={user.avatarUrl} size={56} />
        <div>
          <div className="drawer-name">
            {user.displayName} <RoleBadge role={user.role} />
          </div>
          <div className="muted-text">@{user.username}</div>
        </div>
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

      <ActivitySection user={user} conversationCount={detail.data?.conversations.length ?? 0} openFlags={openFlags} />

      <section className="drawer-section" aria-labelledby="ux2-mod-h">
        <h4 id="ux2-mod-h">Moderation</h4>
        <div className="action-grid">
          {banned ? (
            <button type="button" className="btn" data-testid="admin-unban" disabled={busy} onClick={() => void patch({ banned: false }, 'User unbanned')}>
              Unban
            </button>
          ) : (
            <button type="button" className="btn danger" data-testid="admin-ban" disabled={busy || isSelf} onClick={() => setBanOpen((o) => !o)} aria-expanded={banOpen}>
              Ban...
            </button>
          )}
          {suspended ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void suspendUntil(null, 'Suspension lifted')}>
              Lift suspension
            </button>
          ) : null}
          <button type="button" className="btn" disabled={busy || user.strikes === 0} onClick={() => void patch({ resetStrikes: true }, 'Strikes reset')}>
            Reset strikes
          </button>
          {user.role === 'admin' ? (
            <button type="button" className="btn" data-testid="admin-demote" disabled={busy || isSelf} onClick={() => void changeRole('user')}>
              Demote to user
            </button>
          ) : (
            <button type="button" className="btn" data-testid="admin-make-admin" disabled={busy || banned || isSelf} title={banned ? 'Unban the user first' : undefined} onClick={() => void changeRole('admin')}>
              Make admin
            </button>
          )}
        </div>

        {banOpen && !banned && (
          <div className="inline-panel">
            <label className="field">
              <span className="label">Ban reason (shown in the audit log)</span>
              <input className="input" value={banReason} maxLength={MAX_REASON} data-autofocus onChange={(e) => setBanReason(e.target.value)} />
            </label>
            <div className="ux2-counter">
              {banReason.length} / {MAX_REASON}
            </div>
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => setBanOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn danger" data-testid="admin-ban-submit" disabled={busy} onClick={() => void submitBan()}>
                Ban user
              </button>
            </div>
          </div>
        )}

        {!banned && (
          <div className="field">
            <span className="label">Suspend</span>
            <div className="btn-row">
              {SUSPEND_PRESETS.map((p) => (
                <button key={p.label} type="button" className="btn small" disabled={busy || isSelf} onClick={() => void suspendUntil(Date.now() + p.ms, `Suspended for ${p.label}`)}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="inline-form">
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
              <button type="button" className="btn small" disabled={busy || isSelf || !customUntil} onClick={() => void customSuspend()}>
                Suspend until
              </button>
            </div>
            {customError && (
              <p className="ux2-field-error" role="alert">
                {customError}
              </p>
            )}
          </div>
        )}
      </section>

      <StrikesTimeline flags={flags} strikes={user.strikes} />

      <NotesSection userId={userId} onChanged={() => undefined} />

      <section className="drawer-section">
        <h4>Flags ({flags?.length ?? 0})</h4>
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
      </section>

      {detail.data && detail.data.conversations.length > 0 && (
        <section className="drawer-section">
          <h4>Conversations</h4>
          <ul className="flag-mini-list">
            {detail.data.conversations.map((c) => (
              <li key={c.id}>
                <span>{c.name ?? (c.type === 'dm' ? 'Direct message' : 'Group')}</span>
                <span className="muted-text">{c.memberCount} members</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="drawer-section">
        <h4>Sessions</h4>
        <p className="muted-text">Signs the user out on every device and closes their open connections.</p>
        <button type="button" className="btn" data-testid="admin-logout-all" disabled={busy || isSelf} onClick={() => void logoutAll()}>
          Log out all sessions
        </button>
      </section>

      <section className="drawer-section">
        <h4>Reset password</h4>
        <div className="inline-form">
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="New password (8+ characters)"
            aria-label="New password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <button type="button" className="btn" disabled={busy || newPassword.length < 8} onClick={() => void resetPassword()}>
            Reset
          </button>
        </div>
        {newPassword.length > 0 && newPassword.length < 8 && <p className="ux2-field-error">Use at least 8 characters.</p>}
      </section>

      <section className="drawer-section danger-zone">
        <h4>Delete account</h4>
        <p className="muted-text">Permanently removes the account and its data.</p>
        <label className="field">
          <span className="label">
            {isSelf ? 'You cannot delete your own account here.' : <>Type <code>{user.username}</code> to confirm</>}
          </span>
          <div className="inline-form">
            <input
              className="input"
              aria-label="Type username to confirm deletion"
              value={deleteName}
              onChange={(e) => setDeleteName(e.target.value)}
              disabled={isSelf}
            />
            <button type="button" className="btn danger" data-testid="admin-delete-user" disabled={busy || isSelf || deleteName !== user.username} onClick={() => void deleteUser()}>
              Delete
            </button>
          </div>
        </label>
      </section>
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
