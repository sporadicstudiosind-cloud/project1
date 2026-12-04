import { useEffect, useState } from 'react'
import { Avatar, Badge, Button, Icon, Input, Switch } from '../../../ds'
import { adminApi, adminUx2Api, type UserFilter } from '../../../adminApi'

import { assignableRoles, can, canActOn, ROLE_LABEL, useSafety } from '../../../components/admin/access'
import { VerifiedTick } from '../../../components/VerifiedTick'
import type { AdminUser, BulkUserAction, Me, UserRole } from '../../../types'
import { isMissing, xApi } from '../api'
import { Chip, Problem, ago, num, useConfirm, useLoad, useRun } from '../kit'

const PAGE_SIZE = 50
const FILTERS: { key: UserFilter; label: string }[] = [
  { key: 'all', label: 'Everyone' }, { key: 'banned', label: 'Banned' }, { key: 'suspended', label: 'Suspended' }, { key: 'flagged', label: 'Flagged' },
  { key: 'admins', label: 'Staff' }, { key: 'name_held', label: 'Hidden names' }, { key: 'name_locked', label: 'Locked names' },
]
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
type Row = AdminUser & { nextAccess?: boolean }

export function People({ me, onOpenUser }: { me: Me; onOpenUser: (id: number) => void }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<UserFilter>('all')
  const [page, setPage] = useState(1)
  const [checked, setChecked] = useState<Set<number>>(new Set())
  const [hours, setHours] = useState(24)
  const [purgeN, setPurgeN] = useState(20)
  const [bulkRoleValue, setBulkRoleValue] = useState<UserRole | ''>('')
  const policy = useSafety()
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()

  useEffect(() => { const t = window.setTimeout(() => { setQ(input.trim()); setPage(1) }, 250); return () => window.clearTimeout(t) }, [input])
  const list = useLoad(() => adminApi.users(q, filter, page), [q, filter, page])
  const rows = (list.data?.users ?? []) as Row[]
  const total = list.data?.total ?? 0
  useEffect(() => setChecked(new Set()), [q, filter, page])

  const selectable = (u: AdminUser) => canActOn(me, u)
  const selectableIds = rows.filter(selectable).map((r) => r.id)
  const ids = rows.filter((r) => checked.has(r.id) && selectable(r)).map((r) => r.id)
  const allChecked = selectableIds.length > 0 && selectableIds.every((i) => checked.has(i))
  const toggle = (id: number) => setChecked((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const bulkUsers = async (action: BulkUserAction, extra: { reason?: string; hours?: number }, done: string) => {
    const r = await run(() => adminUx2Api.bulkUsers(ids, action, extra), done)
    if (r) { setChecked(new Set()); list.reload() }
  }
  const bulkBan = async () => {
    const a = await ask({ title: `Ban ${plural(ids.length, 'person')}?`, body: 'They are signed out and cannot sign in again until you unban them.', confirmLabel: 'Ban', danger: true, reason: policy.requireReason ? 'required' : 'optional' })
    if (a) await bulkUsers('ban', { reason: a.reason }, `Banned ${plural(ids.length, 'person')}`)
  }
  const bulkSuspend = async () => {
    const a = await ask({ title: `Suspend ${plural(ids.length, 'person')} for ${hours} hours?`, body: 'They can look around but cannot chat until it ends.', confirmLabel: 'Suspend', danger: true, reason: policy.requireReason ? 'required' : 'optional' })
    if (a) await bulkUsers('suspend', { hours, reason: a.reason }, `Suspended ${plural(ids.length, 'person')}`)
  }
  const bulkLogout = async () => {
    const a = await ask({ title: `Sign out ${plural(ids.length, 'person')} everywhere?`, body: 'Every device they are signed in on is signed out.', confirmLabel: 'Sign them out', danger: true })
    if (a) await bulkUsers('logout', {}, 'Signed out')
  }
  const bulkRole = async () => {
    if (!bulkRoleValue) return
    const role = bulkRoleValue
    const a = await ask({ title: `Make ${plural(ids.length, 'person')} ${ROLE_LABEL[role].toLowerCase()}?`, body: role === 'user' ? 'They lose access to the admin console at once.' : 'They get that role\'s powers straight away.', confirmLabel: `Make ${ROLE_LABEL[role].toLowerCase()}`, danger: role === 'user' })
    if (!a) return
    const r = await run(async () => {
      try { return await xApi.bulk({ action: 'role', userIds: ids, role }) } catch (e) {
        if (!isMissing(e)) throw e
        for (const id of ids) await adminApi.updateUser(id, { role })
        return true
      }
    }, 'Roles changed')
    if (r) { setChecked(new Set()); list.reload() }
  }
  const bulkPurge = async () => {
    const a = await ask({ title: `Delete the last ${purgeN} messages from ${plural(ids.length, 'person')}?`, body: 'The messages are removed for everyone. This can be undone from the audit log for a short while.', confirmLabel: 'Delete messages', danger: true, reason: policy.requireReason ? 'required' : 'optional' })
    if (a) {
      const r = await run(() => xApi.bulk({ action: 'purge', userIds: ids, n: purgeN }), 'Messages deleted')
      if (r) setChecked(new Set())
    }
  }
  const exportCsv = () => run(() => adminUx2Api.downloadCsv(adminUx2Api.usersCsvPath(q, filter), 'users.csv'))
  const toggleNext = async (u: Row, on: boolean) => {
    const r = await run(() => xApi.setNextAccess(u.id, on), on ? `${u.displayName} can try SillyChat Next` : `${u.displayName} stays on 1.4`)
    if (r !== undefined) list.setData((d) => (d ? { ...d, users: d.users.map((x) => (x.id === u.id ? ({ ...x, nextAccess: on } as AdminUser) : x)) } : d))
  }
  const roleChoices = assignableRoles(me.role)

  return (
    <div className="adm-stack">
      {node}
      <div className="adm-row">
        <div className="adm-grow" style={{ maxWidth: 420 }}>
          <Input aria-label="Search people" placeholder="Search by name or @handle" data-testid="admin-user-search" value={input} onChange={(e) => setInput(e.target.value)} />
        </div>
        <div className="adm-pills" role="group" aria-label="Filter">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" className="adm-pill" aria-pressed={filter === f.key} data-testid={`admin-user-filter-${f.key}`} onClick={() => { setFilter(f.key); setPage(1) }}>{f.label}</button>
          ))}
        </div>
        {can(me, 'export_data') && <Button size="sm" variant="secondary" data-testid="admin-users-csv" onClick={() => void exportCsv()}>Download CSV</Button>}
      </div>

      {list.error && <Problem message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <p className="adm-sub">Loading people...</p>}
      {list.data && rows.length === 0 && <div className="adm-empty"><strong>Nobody here</strong><span>No one matches that search.</span></div>}

      {rows.length > 0 && (
        <div className="adm-list" role="list">
          <label className="adm-item" style={{ background: 'var(--ds-surface-2)' }}>
            <input type="checkbox" className="adm-check" data-testid="admin-user-select-all" checked={allChecked} disabled={!selectableIds.length} onChange={() => setChecked(allChecked ? new Set() : new Set(selectableIds))} aria-label="Select everyone on this page you can act on" />
            <span className="adm-sub">{num(total)} {total === 1 ? 'person' : 'people'}</span>
          </label>
          {rows.map((u) => {
            const banned = !!u.bannedAt
            const suspended = !!u.suspendedUntil && u.suspendedUntil > Date.now()
            return (
              <div key={u.id} role="listitem" className="adm-item adm-item--click" data-testid="admin-user-row" onClick={(e) => { if (!(e.target as HTMLElement).closest('input,button,label,[role=switch]')) onOpenUser(u.id) }}>
                <input type="checkbox" className="adm-check" data-testid="admin-user-select" checked={checked.has(u.id)} disabled={!selectable(u)} onChange={() => toggle(u.id)} aria-label={`Select ${u.displayName}`} />
                <Avatar name={u.displayName} src={u.avatarUrl ?? undefined} color={u.avatarColor} effect={(u as { pfpEffect?: string }).pfpEffect} />
                <div className="adm-item-main">
                  <strong>
                    <button type="button" onClick={() => onOpenUser(u.id)} style={{ all: 'unset', cursor: 'pointer', fontWeight: 'var(--ds-weight-bold)' }}>{u.displayName}</button>
                    <VerifiedTick verified={u.verified} />
                    {u.role !== 'user' && <Chip tone="accent">{ROLE_LABEL[u.role]}</Chip>}
                    {banned && <Chip tone="danger">Banned</Chip>}
                    {suspended && <Chip tone="warn">Suspended</Chip>}
                    {u.strikes > 0 && <Chip tone="warn">{plural(u.strikes, 'strike')}</Chip>}
                    {u.nameHeldAt != null && <span data-testid="admin-user-name-held"><Chip tone="warn">Hidden name</Chip></span>}
                    {u.nameLocked && <span data-testid="admin-user-name-locked"><Chip>Name locked</Chip></span>}
                  </strong>
                  <span className="adm-sub">@{u.username} · joined {ago(u.createdAt)} · {num(u.messageCount)} messages</span>
                </div>
                {me.role === 'owner' && (
                  <span onClick={(e) => e.stopPropagation()} title="Let this person try SillyChat Next">
                    <Switch checked={!!u.nextAccess} disabled={busy} onChange={(on) => void toggleNext(u, on)} aria-label={`Next access for ${u.displayName}`} />
                  </span>
                )}
                <Icon name="more" size={18} />
              </div>
            )
          })}
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="adm-row" style={{ justifyContent: 'center' }}>
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="adm-sub">Page {page} of {Math.ceil(total / PAGE_SIZE)}</span>
          <Button size="sm" variant="secondary" disabled={page * PAGE_SIZE >= total} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}

      {ids.length > 0 && (
        <div className="adm-bulkbar" role="region" aria-label="Bulk actions" data-testid="admin-bulk-bar">
          <Badge kind="soft"><span data-testid="admin-bulk-count">{plural(ids.length, 'person')} selected</span></Badge>
          {can(me, 'ban_users') && <Button size="sm" variant="danger" disabled={busy} data-testid="admin-bulk-ban" onClick={() => void bulkBan()}>Ban</Button>}
          {can(me, 'ban_users') && <Button size="sm" variant="secondary" disabled={busy} data-testid="admin-bulk-unban" onClick={() => void bulkUsers('unban', {}, 'Unbanned')}>Unban</Button>}
          {can(me, 'suspend_users') && (
            <>
              <select className="adm-select" data-testid="admin-bulk-hours" aria-label="Suspend for" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                <option value={1}>1 hour</option><option value={24}>24 hours</option><option value={168}>7 days</option>
              </select>
              <Button size="sm" variant="secondary" disabled={busy} data-testid="admin-bulk-suspend" onClick={() => void bulkSuspend()}>Suspend</Button>
              <Button size="sm" variant="secondary" disabled={busy} data-testid="admin-bulk-unsuspend" onClick={() => void bulkUsers('unsuspend', {}, 'Suspensions lifted')}>Lift suspension</Button>
            </>
          )}
          {can(me, 'logout_users') && <Button size="sm" variant="secondary" disabled={busy} data-testid="admin-bulk-logout" onClick={() => void bulkLogout()}>Sign out</Button>}
          {can(me, 'manage_roles') && roleChoices.length > 0 && (
            <>
              <select className="adm-select" data-testid="admin-bulk-role" aria-label="New role" value={bulkRoleValue} onChange={(e) => setBulkRoleValue(e.target.value as UserRole | '')}>
                <option value="">Change role...</option>
                {roleChoices.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              <Button size="sm" variant="secondary" disabled={busy || !bulkRoleValue} onClick={() => void bulkRole()}>Apply role</Button>
            </>
          )}
          {can(me, 'delete_messages') && (
            <>
              <select className="adm-select" aria-label="How many messages" value={purgeN} onChange={(e) => setPurgeN(Number(e.target.value))}>
                {[10, 20, 50, 100].map((n) => <option key={n} value={n}>Last {n}</option>)}
              </select>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void bulkPurge()}>Delete messages</Button>
            </>
          )}
          <Button size="sm" variant="ghost" data-testid="admin-bulk-clear" onClick={() => setChecked(new Set())}>Clear</Button>
        </div>
      )}
    </div>
  )
}
