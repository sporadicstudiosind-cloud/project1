import type { ReactNode } from 'react'
import { Button } from '../../../ds'
import type { Me } from '../../../types'
import { xApi } from '../api'
import { Card, Chip, NotAvailable, Problem, fmtTime, num, useLoad } from '../kit'

function Ring({ ratio }: { ratio: number }) {
  const r = 70, c = 2 * Math.PI * r
  const clamped = Math.min(1, Math.max(0, ratio))
  const color = ratio >= 0.9 ? 'var(--ds-danger)' : ratio >= 0.7 ? 'var(--ds-warn)' : 'var(--ds-success)'
  return (
    <div className="adm-meter" role="img" aria-label={`${Math.round(ratio * 100)}% of today's database budget used`} data-testid="admin-usage-ring">
      <svg width="168" height="168" viewBox="0 0 168 168">
        <circle cx="84" cy="84" r={r} fill="none" stroke="var(--ds-surface-2)" strokeWidth="14" />
        <circle className="adm-meter-ring" cx="84" cy="84" r={r} fill="none" stroke={color} strokeWidth="14" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - clamped)} />
      </svg>
      <div className="adm-meter-label"><b>{Math.round(ratio * 100)}%</b><span className="adm-sub">used today</span></div>
    </div>
  )
}

export function UsagePage({ embedded }: { me: Me; embedded: ReactNode }) {
  const u = useLoad(() => xApi.usage(), [])
  const d = u.data
  const read = d?.rowsReadToday ?? null
  const ratio = d && read != null && d.cap > 0 ? read / d.cap : 0
  return (
    <div className="adm-stack">
      <Card title="Today's database budget" hint="Rows read count against the daily cap. It resets at the time shown, in your local time." actions={<Button size="sm" variant="secondary" onClick={u.reload}>Refresh</Button>}>
        {u.missing ? <NotAvailable what="The usage meter" /> : u.error ? <Problem message={u.error} onRetry={u.reload} /> : !d ? <p className="adm-sub">Loading...</p> : read == null ? <p className="adm-sub">Live numbers are off: the server has no Cloudflare analytics key. Usage still shows in the Cloudflare dashboard under D1.</p> : (
          <div className="adm-row" style={{ gap: 'var(--ds-space-6)', alignItems: 'center' }}>
            <Ring ratio={ratio} />
            <div className="adm-grid adm-grow">
              <div className="adm-tile"><b>{num(read)}</b><span>rows read of {num(d.cap)}</span></div>
              <div className="adm-tile"><b>{num(d.rowsWrittenToday ?? 0)}</b><span>rows written</span></div>
              <div className="adm-tile"><b>{fmtTime(d.resetAt)}</b><span>resets</span></div>
              {ratio >= 0.8 && <Chip tone={ratio >= 0.95 ? 'danger' : 'warn'}>{ratio >= 0.95 ? 'Almost out. The site may rest soon.' : 'Over 80% used. Heavy features may switch off.'}</Chip>}
            </div>
          </div>
        )}
      </Card>
      {d?.topQueries && (
        <Card title="Heaviest queries today" hint="The queries that read the most rows. Trim these first.">
          {d.topQueries.length === 0 ? <p className="adm-sub">Nothing recorded yet.</p> : (
            <table className="adm-table" data-testid="admin-top-queries">
              <thead><tr><th>Query</th><th style={{ textAlign: 'right' }}>Rows read</th><th style={{ textAlign: 'right' }}>Share</th></tr></thead>
              <tbody>{d.topQueries.map((q, i) => (
                <tr key={i}><td className="adm-code">{q.query || '(unnamed query)'}{q.count ? <span className="adm-sub"> · run {num(q.count)}×</span> : null}</td><td style={{ textAlign: 'right' }}>{num(q.rowsRead)}</td><td style={{ textAlign: 'right' }}>{read ? Math.round((q.rowsRead / read) * 100) : 0}%</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>
      )}
      <Card title="Storage, files and services" hint="Files, purges, background jobs, kill switches and service status.">{embedded}</Card>
    </div>
  )
}
