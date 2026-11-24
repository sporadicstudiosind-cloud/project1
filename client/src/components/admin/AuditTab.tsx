import { Fragment, useState } from 'react'
import { adminApi, adminUx2Api, type AuditQuery } from '../../adminApi'
import type { Me } from '../../types'
// ---- v4:CLIENT-ADMIN imports ----
import { missing } from './access'
import { Guard, fmtDateTime, Pager, reportError, useLoader } from './shared'
// ---- end v4:CLIENT-ADMIN imports ----
import { AUDIT_ACTION_OPTIONS, auditSentence, detailRows } from './ux2/auditFormat'
import './ux2/ux2.css'

const PAGE_SIZE = 50

/** Start of a local calendar day, or the end of one, as epoch ms (the API takes ms). */
function dayBound(date: string, end: boolean): string | undefined {
  if (!date) return undefined
  const ts = new Date(`${date}T${end ? '23:59:59.999' : '00:00:00'}`).getTime()
  return Number.isNaN(ts) ? undefined : String(ts)
}

export function AuditTab({ me }: { me: Me }) {
  const [action, setAction] = useState('')
  const [adminId, setAdminId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [openIds, setOpenIds] = useState<Set<number>>(() => new Set())

  const query: AuditQuery = {
    action: action || undefined,
    adminId: adminId ? Number(adminId) : undefined,
    from: dayBound(from, false),
    to: dayBound(to, true),
    page,
  }
  const rangeError = from && to && from > to ? 'The start date is after the end date.' : null

  const audit = useLoader(
    () => adminUx2Api.auditQuery(query),
    [action, adminId, from, to, page],
  )
  // Admins are the only people who can appear as the actor, so their list fills the filter.
  const admins = useLoader(() => adminApi.users('', 'admins', 1), [])
  const entries = audit.data?.entries ?? []

  const resetPaging = () => {
    setPage(1)
    setOpenIds(new Set())
  }

  const toggleDetails = (id: number) =>
    setOpenIds((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const exportCsv = async () => {
    try {
      await adminUx2Api.downloadCsv(adminUx2Api.auditCsvPath(query), 'sillychat-audit.csv')
    } catch (err) {
      reportError(err)
    }
  }

  const clear = () => {
    setAction('')
    setAdminId('')
    setFrom('')
    setTo('')
    resetPaging()
  }

  const filtered = Boolean(action || adminId || from || to)

  return (
    <div className="admin-stack">
      <div className="ux2-filter-grid" role="search" aria-label="Filter audit log">
        <label className="field">
          <span className="label">Action</span>
          <select
            className="input"
            data-testid="admin-audit-filter-action"
            value={action}
            onChange={(e) => {
              setAction(e.target.value)
              resetPaging()
            }}
          >
            <option value="">All actions</option>
            {AUDIT_ACTION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="label">Admin</span>
          <select
            className="input"
            data-testid="admin-audit-filter-admin"
            value={adminId}
            onChange={(e) => {
              setAdminId(e.target.value)
              resetPaging()
            }}
          >
            <option value="">Any admin</option>
            {(admins.data?.users ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.displayName} (@{u.username})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="label">From</span>
          <input
            className="input"
            type="date"
            data-testid="admin-audit-filter-from"
            value={from}
            max={to || undefined}
            onChange={(e) => {
              setFrom(e.target.value)
              resetPaging()
            }}
          />
        </label>
        <label className="field">
          <span className="label">To</span>
          <input
            className="input"
            type="date"
            data-testid="admin-audit-filter-to"
            value={to}
            min={from || undefined}
            onChange={(e) => {
              setTo(e.target.value)
              resetPaging()
            }}
          />
        </label>
        <div className="btn-row">
          <button type="button" className="btn small" data-testid="admin-audit-filter-clear" disabled={!filtered} onClick={clear}>
            Clear filters
          </button>
          <Guard allowed={!missing(me, 'export_data')} reason={missing(me, 'export_data')}>
            <button type="button" className="btn small" data-testid="admin-audit-csv" onClick={() => void exportCsv()}>
              Download CSV
            </button>
          </Guard>
        </div>
      </div>

      {rangeError && <div className="form-error">{rangeError}</div>}
      {audit.error && <div className="form-error">{audit.error}</div>}

      <div className="table-wrap">
        <table className="admin-table" data-testid="admin-audit-table">
          <thead>
            <tr>
              <th>When</th>
              <th>What happened</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const isOpen = openIds.has(e.id)
              const rows = detailRows(e.details)
              const detailsId = `audit-details-${e.id}`
              return (
                <Fragment key={e.id}>
                  <tr data-testid="admin-audit-row">
                    <td className="nowrap">
                      <time dateTime={new Date(e.createdAt).toISOString()}>{fmtDateTime(e.createdAt)}</time>
                    </td>
                    <td className="ux2-audit-what">
                      <div>{auditSentence(e)}</div>
                      <code>{e.action}</code>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn small ghost"
                        aria-expanded={isOpen}
                        aria-controls={detailsId}
                        data-testid="admin-audit-details"
                        onClick={() => toggleDetails(e.id)}
                      >
                        {isOpen ? 'Hide' : rows.length > 0 ? `Details (${rows.length})` : 'Details'}
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="ux2-detail-row" id={detailsId}>
                      <td colSpan={3}>
                        {rows.length === 0 ? (
                          <p className="muted-text">No extra details were recorded.</p>
                        ) : (
                          <dl className="ux2-details-dl">
                            {rows.map((r) => (
                              <Fragment key={r.key}>
                                <dt>{r.key}</dt>
                                <dd>{r.raw ? <pre>{r.value}</pre> : r.value}</dd>
                              </Fragment>
                            ))}
                          </dl>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
        {audit.loading && entries.length === 0 && <p className="muted-text table-empty">Loading audit log...</p>}
        {!audit.loading && entries.length === 0 && !audit.error && (
          <p className="muted-text table-empty">{filtered ? 'No audit entries match these filters.' : 'No audit entries yet.'}</p>
        )}
      </div>
      <Pager page={page} total={audit.data?.total ?? 0} pageSize={PAGE_SIZE} onPage={setPage} />
    </div>
  )
}
