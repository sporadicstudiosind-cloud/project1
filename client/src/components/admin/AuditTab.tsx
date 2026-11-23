import { useState } from 'react'
import { adminApi } from '../../adminApi'
import { fmtDateTime, Pager, useLoader } from './shared'

const PAGE_SIZE = 50

function describe(details: Record<string, unknown> | null): string {
  if (!details) return ''
  const text = JSON.stringify(details)
  return text === '{}' ? '' : text
}

export function AuditTab() {
  const [page, setPage] = useState(1)
  const audit = useLoader(() => adminApi.audit(page), [page])
  const entries = audit.data?.entries ?? []

  return (
    <div className="admin-stack">
      {audit.error && <div className="form-error">{audit.error}</div>}
      <div className="table-wrap">
        <table className="admin-table" data-testid="admin-audit-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Admin</th>
              <th>Action</th>
              <th>Target</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const details = describe(e.details)
              return (
                <tr key={e.id}>
                  <td className="nowrap">{fmtDateTime(e.createdAt)}</td>
                  <td>{e.admin?.displayName ?? 'System'}</td>
                  <td>
                    <code className="audit-action">{e.action}</code>
                  </td>
                  <td className="nowrap">{e.targetType ? `${e.targetType} #${e.targetId ?? ''}` : '—'}</td>
                  <td className="audit-details" title={details}>
                    {details || '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!audit.loading && entries.length === 0 && !audit.error && <p className="muted-text table-empty">No audit entries yet.</p>}
      </div>
      <Pager page={page} total={audit.data?.total ?? 0} pageSize={PAGE_SIZE} onPage={setPage} />
    </div>
  )
}
