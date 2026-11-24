import { adminApi } from '../../adminApi'
import { onFlagEvent } from '../../modstate'
import { useEffect } from 'react'
import type { AdminStats, AiModerationStatus, ModerationProvider, ProviderStatus } from '../../types'
import { fmtDateTime, SeverityChip, useLoader, type Loader } from './shared'
import type { AdminTab } from './AdminConsole'

const STATUS_REFRESH_MS = 15_000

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

  const status: Loader<AiModerationStatus> = useLoader(() => adminApi.moderationStatus(), [])
  useEffect(() => {
    // Live quota/backlog numbers while the console is open. reload() is stable.
    const id = window.setInterval(() => status.reload(), STATUS_REFRESH_MS)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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

      <ModerationStatusPanel status={status} onSettings={() => onTab('settings')} />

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

function ModerationStatusPanel({ status, onSettings }: { status: Loader<AiModerationStatus>; onSettings: () => void }) {
  const data = status.data
  return (
    <section className="admin-panel" data-testid="admin-ai-status">
      <div className="panel-head">
        <h3>AI moderation</h3>
        <button type="button" className="btn small ghost" onClick={onSettings}>
          Settings
        </button>
      </div>
      {status.error && <div className="form-error">{status.error}</div>}
      {!data && !status.error && <p className="muted-text">Loading status...</p>}
      {data && (
        <>
          {!data.active && (
            <p className="form-error admin-inline-note">Moderation is inactive: it is disabled or no provider has an API key.</p>
          )}
          <div className="provider-status-grid">
            {(Object.entries(data.providers) as [ModerationProvider, ProviderStatus | undefined][])
              .filter((entry): entry is [ModerationProvider, ProviderStatus] => !!entry[1])
              .map(([key, provider]) => (
                <ProviderStatusCard key={key} name={key} provider={provider} primary={data.primary === key} />
              ))}
          </div>
          <div className={data.pending > 0 ? 'backlog warn' : 'backlog'} data-testid="admin-ai-backlog" data-pending={data.pending}>
            <strong>
              Backlog: {data.pending.toLocaleString()} {data.pending === 1 ? 'message' : 'messages'} waiting to be scanned
            </strong>
            <span className="help-text">
              Messages stay visible while waiting; they're scanned when a provider has quota again. Batch size {data.batchSize}.
              {data.fallback ? ' Fallback to other providers is on.' : ' Fallback is off.'}
            </span>
          </div>
        </>
      )}
    </section>
  )
}

function ProviderStatusCard({ name, provider, primary }: { name: ModerationProvider; provider: ProviderStatus; primary: boolean }) {
  const limited = provider.dailyLimit > 0
  const pct = limited ? Math.min(100, (provider.usedToday / provider.dailyLimit) * 100) : 0
  return (
    <div className="provider-status" data-testid={`admin-ai-provider-${name}`}>
      <div className="panel-head">
        <span className="mini-title">{provider.label}</span>
        {primary && <span className="status-chip ok">Primary</span>}
      </div>
      <span className="mini-sub">
        Model <code>{provider.model}</code>
      </span>
      <span className="mini-sub">
        {!provider.configured ? (
          <span className="status-chip">Not configured</span>
        ) : provider.available ? (
          <span className="status-chip ok">Available</span>
        ) : (
          <span className="status-chip suspended">
            {provider.unavailableReason ?? 'Unavailable'}
            {provider.availableAt ? ` · until ${fmtDateTime(provider.availableAt)}` : ''}
          </span>
        )}
      </span>
      <span className="quota-text">
        Used today {provider.usedToday.toLocaleString()}
        {limited ? ` / ${provider.dailyLimit.toLocaleString()}` : ' (no local limit)'}
      </span>
      {limited && (
        <div
          className="quota-bar"
          role="progressbar"
          aria-label={`${provider.label} requests used today`}
          aria-valuemin={0}
          aria-valuemax={provider.dailyLimit}
          aria-valuenow={Math.min(provider.usedToday, provider.dailyLimit)}
        >
          <div className={pct >= 100 ? 'quota-fill full' : 'quota-fill'} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}
