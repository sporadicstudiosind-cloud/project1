import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { adminApi, type AdminUserPatch, type UserFilter } from '../../adminApi'
import { Avatar } from '../Avatar'
import type { AdminUser, Flag } from '../../types'
import { fmtDate, fmtDateTime, Notice, Pager, RoleBadge, SeverityChip, useLoader, useNotice } from './shared'

const PAGE_SIZE = 50
const FILTERS: { key: UserFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'banned', label: 'Banned' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'admins', label: 'Admins' },
]
const HOUR = 60 * 60 * 1000

export function UsersTab({ meId }: { meId: number }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<UserFilter>('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<number | null>(null)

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
      </div>

      {users.error && <div className="form-error">{users.error}</div>}

      <div className="table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th className="num">Strikes</th>
              <th>Status</th>
              <th className="num">Messages</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <UserRow key={u.id} user={u} onOpen={() => setSelected(u.id)} />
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

function UserRow({ user: u, onOpen }: { user: AdminUser; onOpen: () => void }) {
  const banned = !!u.bannedAt
  const suspended = !!u.suspendedUntil && u.suspendedUntil > Date.now()
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <tr className="admin-user-row" data-testid="admin-user-row" tabIndex={0} onClick={onOpen} onKeyDown={onKey}>
      <td>
        <div className="user-cell">
          <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={32} />
          <div className="user-cell-text">
            <span className="user-name">{u.displayName}</span>
            <span className="muted-text">@{u.username}</span>
          </div>
        </div>
      </td>
      <td>
        <RoleBadge role={u.role} />
        {u.role !== 'admin' && <span className="muted-text">User</span>}
      </td>
      <td className="num">{u.strikes}</td>
      <td>
        {banned && <span className="status-chip banned">Banned</span>}
        {!banned && suspended && <span className="status-chip suspended">Suspended</span>}
        {!banned && !suspended && <span className="status-chip ok">Active</span>}
      </td>
      <td className="num">{u.messageCount.toLocaleString()}</td>
      <td className="nowrap">{fmtDate(u.createdAt)}</td>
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
  const [newPassword, setNewPassword] = useState('')
  const [deleteName, setDeleteName] = useState('')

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

  /** Applies a PATCH and mirrors the server's returned user into the drawer. */
  const patch = async (body: AdminUserPatch, message: string) => {
    setBusy(true)
    setNotice(null)
    try {
      const updated = await adminApi.updateUser(userId, body)
      setUser(updated)
      ok(message)
      onChanged()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const run = async (fn: () => Promise<void>, message: string) => {
    setBusy(true)
    setNotice(null)
    try {
      await fn()
      ok(message)
      onChanged()
      detail.reload()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const suspendUntil = (until: number | null, message: string) => patch({ suspendedUntil: until }, message)

  const submitBan = async () => {
    const reason = banReason.trim()
    setBanOpen(false)
    setBanReason('')
    await patch({ banned: true, banReason: reason }, 'User banned')
  }

  const customSuspend = () => {
    const ts = new Date(customUntil).getTime()
    if (!customUntil || Number.isNaN(ts) || ts <= Date.now()) {
      setNotice({ ok: false, text: 'Pick a time in the future' })
      return
    }
    setCustomUntil('')
    void suspendUntil(ts, `Suspended until ${fmtDateTime(ts)}`)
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
      <Drawer onClose={onClose} title="User">
        <div className="form-error">{detail.error}</div>
      </Drawer>
    )
  }
  if (!user) {
    return (
      <Drawer onClose={onClose} title="User">
        <p className="muted-text">Loading...</p>
      </Drawer>
    )
  }

  const suspended = !!user.suspendedUntil && user.suspendedUntil > Date.now()
  const banned = !!user.bannedAt

  return (
    <Drawer onClose={onClose} title={user.displayName}>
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
        <div>
          <dt>Strikes</dt>
          <dd>{user.strikes}</dd>
        </div>
        <div>
          <dt>Messages</dt>
          <dd>{user.messageCount.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Joined</dt>
          <dd>{fmtDate(user.createdAt)}</dd>
        </div>
        <div>
          <dt>Last seen</dt>
          <dd>{user.lastSeen ? fmtDateTime(user.lastSeen) : 'Never'}</dd>
        </div>
      </dl>

      <Notice notice={notice} />

      <section className="drawer-section">
        <h4>Moderation</h4>
        <div className="action-grid">
          {banned ? (
            <button type="button" className="btn" data-testid="admin-unban" disabled={busy} onClick={() => void patch({ banned: false }, 'User unbanned')}>
              Unban
            </button>
          ) : (
            <button type="button" className="btn danger" data-testid="admin-ban" disabled={busy || isSelf} onClick={() => setBanOpen((o) => !o)}>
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
            <button type="button" className="btn" disabled={busy || isSelf} onClick={() => void patch({ role: 'user' }, 'Demoted to user')}>
              Demote to user
            </button>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => void patch({ role: 'admin' }, 'Promoted to admin')}>
              Make admin
            </button>
          )}
        </div>

        {banOpen && !banned && (
          <div className="inline-panel">
            <label className="field">
              <span className="label">Ban reason (shown in the audit log)</span>
              <input className="input" value={banReason} maxLength={300} autoFocus onChange={(e) => setBanReason(e.target.value)} />
            </label>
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
                value={customUntil}
                onChange={(e) => setCustomUntil(e.target.value)}
              />
              <button type="button" className="btn small" disabled={busy || isSelf || !customUntil} onClick={customSuspend}>
                Suspend until
              </button>
            </div>
          </div>
        )}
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
      </section>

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

      <section className="drawer-section danger-zone">
        <h4>Delete account</h4>
        <p className="muted-text">Permanently removes the account and its data. Type the username to confirm.</p>
        <div className="inline-form">
          <input
            className="input"
            placeholder={user.username}
            aria-label="Type username to confirm deletion"
            value={deleteName}
            onChange={(e) => setDeleteName(e.target.value)}
            disabled={isSelf}
          />
          <button type="button" className="btn danger" data-testid="admin-delete-user" disabled={busy || isSelf || deleteName !== user.username} onClick={() => void deleteUser()}>
            Delete
          </button>
        </div>
      </section>
    </Drawer>
  )
}

function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="admin-drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="admin-drawer" role="dialog" aria-modal="true" aria-label={title} data-testid="admin-user-drawer">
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
