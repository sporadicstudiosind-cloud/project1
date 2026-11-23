import { adminApi } from '../../adminApi'
import { onFlagEvent } from '../../modstate'
import { useEffect } from 'react'
import type { AdminStats } from '../../types'
import { fmtDateTime, SeverityChip, useLoader, type Loader } from './shared'
import type { AdminTab } from './AdminConsole'

const STAT_LABELS: { key: keyof AdminStats; label: string }[] = [
  { key: 'users', label: 'Users' },
  { key: 'onlineUsers', label: 'Online now' },
  { key: 'bannedUsers', label: 'Banned' },
  { key: 'suspendedUsers', label: 'Suspended' },
  { key: 'conversations', label: 'Conversations' },
  { key: 'messages', label: 'Messages' },
  { key: 'messagesToday', label: 'Messages today' },
  { key: 'openFlags', label: 'Open flags' },
  { key: 'flagsToday', label: 'Flags today' },
]

const QUICK_LINKS: { tab: AdminTab; label: string }[] = [
  { tab: 'users', label: 'Manage users' },
  { tab: 'moderation', label: 'Review queue' },
  { tab: 'conversations', label: 'Browse conversations' },
  { tab: 'settings', label: 'Moderation settings' },
  { tab: 'audit', label: 'Audit log' },
]

export function DashboardTab({ onTab }: { onTab: (tab: AdminTab) => void }) {
  const stats: Loader<AdminStats> = useLoader(() => adminApi.stats(), [])
  const flags = useLoader(() => adminApi.flags('open', 1), [])

  useEffect(
    () =>
      onFlagEvent(() => {
        stats.reload()
        flags.reload()
      }),
    // The loaders' reload functions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const latest = flags.data?.flags.slice(0, 5) ?? []

  return (
    <div className="admin-dashboard">
      {stats.error && <div className="form-error">{stats.error}</div>}
      <div className="stat-grid">
        {STAT_LABELS.map((s) => (
          <div className="stat-card" key={s.key} data-testid={`stat-${s.key}`}>
            <span className="stat-label">{s.label}</span>
            <span className="stat-value">{stats.data ? stats.data[s.key].toLocaleString() : '—'}</span>
          </div>
        ))}
      </div>

      <div className="admin-grid-2">
        <section className="admin-panel">
          <div className="panel-head">
            <h3>Latest open flags</h3>
            <button type="button" className="btn small ghost" onClick={() => onTab('moderation')}>
              View queue
            </button>
          </div>
          {flags.error && <div className="form-error">{flags.error}</div>}
          {!flags.loading && latest.length === 0 && <p className="muted-text">No open flags. Nice and quiet.</p>}
          <ul className="mini-list">
            {latest.map((f) => (
              <li key={f.id}>
                <button type="button" className="mini-row" onClick={() => onTab('moderation')}>
                  <SeverityChip severity={f.severity} />
                  <span className="mini-main">
                    <span className="mini-title">
                      {f.user.displayName} <span className="muted-text">@{f.user.username}</span>
                    </span>
                    <span className="mini-sub">{f.reason || f.categories.join(', ') || 'No reason given'}</span>
                  </span>
                  <span className="mini-time">{fmtDateTime(f.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="admin-panel">
          <div className="panel-head">
            <h3>Quick links</h3>
          </div>
          <div className="quick-links">
            {QUICK_LINKS.map((q) => (
              <button key={q.tab} type="button" className="btn" onClick={() => onTab(q.tab)}>
                {q.label}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
