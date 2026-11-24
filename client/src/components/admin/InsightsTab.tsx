import { useEffect } from 'react'
import { adminApi, type ModerationStats } from '../../adminApi'
import type { AiModerationStatus, ModerationProvider, ProviderStatus } from '../../types'
import { EmptyState, Skeleton } from '../../ui'
import { fmtDateTime, useLoader, type Loader } from './shared'
import { HBarList, StackedBar, type HBarItem } from './feat/charts'
import { pct } from './feat/format'
import './feat/feat.css'

const WINDOW_DAYS = 30
const STATUS_REFRESH_MS = 30_000

const CATEGORY_LABELS: Record<string, string> = {
  harassment: 'Harassment',
  hate: 'Hate',
  sexual: 'Sexual content',
  violence: 'Violence',
  spam: 'Spam',
  self_harm: 'Self-harm',
  threat: 'Threats',
  profanity: 'Profanity',
  blocklist: 'Blocklist',
}

const SOURCE_LABELS: Record<keyof ModerationStats['bySource'], string> = {
  ai: 'AI scan',
  report: 'User report',
  admin: 'Admin',
}

const SEVERITY: { key: keyof ModerationStats['bySeverity']; label: string; tone: 'online' | 'away' | 'danger' }[] = [
  { key: 'low', label: 'Low', tone: 'online' },
  { key: 'medium', label: 'Medium', tone: 'away' },
  { key: 'high', label: 'High', tone: 'danger' },
]

function categoryLabel(key: string): string {
  return CATEGORY_LABELS[key] ?? key.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

export function InsightsTab() {
  const stats: Loader<ModerationStats> = useLoader(() => adminApi.moderationStats(WINDOW_DAYS), [])
  const status: Loader<AiModerationStatus> = useLoader(() => adminApi.moderationStatus(), [])

  useEffect(() => {
    const id = window.setInterval(() => status.reload(), STATUS_REFRESH_MS)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const data = stats.data
  const decided = data ? data.upheld + data.dismissed : 0
  const dismissRate = data ? (decided > 0 ? data.dismissed / decided : data.dismissRate) : 0

  const categories: HBarItem[] = data
    ? Object.entries(data.byCategory)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([key, value]): HBarItem => ({ key, label: categoryLabel(key), value }))
    : []

  const sources: HBarItem[] = data
    ? (Object.keys(SOURCE_LABELS) as (keyof ModerationStats['bySource'])[]).map((k): HBarItem => ({
        key: k,
        label: SOURCE_LABELS[k],
        value: data.bySource[k] ?? 0,
        tone: k === 'ai' ? 'accent' : k === 'report' ? 'away' : 'muted',
      }))
    : []

  return (
    <div className="admin-dashboard" data-testid="admin-insights">
      <div className="feat-toolbar-row">
        <h3 className="feat-section-title">Moderation, last {WINDOW_DAYS} days</h3>
        <button
          type="button"
          className="btn small ghost"
          onClick={() => {
            stats.reload()
            status.reload()
          }}
        >
          Refresh
        </button>
      </div>
      {stats.error && <div className="form-error">{stats.error}</div>}

      {!data && !stats.error && <Skeleton w="100%" h={96} radius={12} />}
      {data && (
        <div className="feat-kpis" data-testid="admin-insights-kpis">
          <Kpi label="Still open" value={data.open} />
          <Kpi label="Upheld" value={data.upheld} />
          <Kpi label="Dismissed" value={data.dismissed} />
          <Kpi label="Dismiss rate" value={decided > 0 ? pct(dismissRate) : '—'} testid="admin-dismiss-rate" />
        </div>
      )}
      {data && (
        <section className="admin-panel">
          <div className="panel-head">
            <h3>Upheld or dismissed</h3>
          </div>
          <StackedBar
            label="Decided flags"
            segments={[
              { key: 'upheld', label: 'upheld', value: data.upheld, tone: 'danger' },
              { key: 'dismissed', label: 'dismissed', value: data.dismissed, tone: 'online' },
            ]}
          />
          <ul className="feat-legend">
            <li>
              <span className="feat-swatch feat-tone-danger" aria-hidden="true" /> Upheld: {data.upheld.toLocaleString()}
            </li>
            <li>
              <span className="feat-swatch feat-tone-online" aria-hidden="true" /> Dismissed: {data.dismissed.toLocaleString()}
            </li>
          </ul>
          <p className="feat-explain">
            <strong>What the dismiss rate means.</strong> It is the share of decided flags that a moderator dismissed
            ({decided > 0 ? pct(dismissRate) : 'no decided flags yet'}). Flags that are often dismissed usually mean the AI is
            flagging harmless messages, which we call false positives. This is a proxy, not a measurement: reviewers do not
            record why they dismissed a flag, so some dismissals are judgement calls rather than errors.
          </p>
        </section>
      )}

      <div className="feat-insights-grid">
        <section className="admin-panel" aria-labelledby="insights-categories">
          <div className="panel-head">
            <h3 id="insights-categories">Flags by category</h3>
          </div>
          {data && <HBarList items={categories} unit="flags" emptyText="No categorised flags in this period." />}
          {!data && !stats.error && <Skeleton w="100%" h={160} radius={10} />}
        </section>

        <section className="admin-panel" aria-labelledby="insights-sources">
          <div className="panel-head">
            <h3 id="insights-sources">Flags by source</h3>
          </div>
          {data && <HBarList items={sources} unit="flags" emptyText="No flags in this period." />}
          {!data && !stats.error && <Skeleton w="100%" h={120} radius={10} />}
        </section>

        <section className="admin-panel" aria-labelledby="insights-severity">
          <div className="panel-head">
            <h3 id="insights-severity">Flags by severity</h3>
          </div>
          {data && (
            <HBarList
              items={SEVERITY.map((s) => ({
                key: s.key,
                label: s.label,
                value: data.bySeverity[s.key] ?? 0,
                tone: s.tone,
              }))}
              unit="flags"
              emptyText="No flags in this period."
            />
          )}
          {!data && !stats.error && <Skeleton w="100%" h={120} radius={10} />}
        </section>
      </div>

      <section className="admin-panel" aria-labelledby="insights-providers" data-testid="admin-insights-providers">
        <div className="panel-head">
          <h3 id="insights-providers">Provider usage today</h3>
        </div>
        {status.error && <div className="form-error">{status.error}</div>}
        {!status.data && !status.error && <Skeleton w="100%" h={120} radius={10} />}
        {status.data && <ProviderTable status={status.data} />}
      </section>
    </div>
  )
}

function Kpi({ label, value, testid }: { label: string; value: number | string; testid?: string }) {
  return (
    <div className="stat-card" data-testid={testid}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{typeof value === 'number' ? value.toLocaleString() : value}</span>
    </div>
  )
}

function ProviderTable({ status }: { status: AiModerationStatus }) {
  const entries = (Object.entries(status.providers) as [ModerationProvider, ProviderStatus | undefined][]).filter(
    (e): e is [ModerationProvider, ProviderStatus] => !!e[1],
  )
  if (entries.length === 0) {
    return <EmptyState title="No providers" body="No moderation provider is available on this server." />
  }
  return (
    <div className="table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">Model</th>
            <th scope="col" className="num">
              Used today
            </th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(([key, p]) => {
            const limited = p.dailyLimit > 0
            const fill = limited ? Math.min(100, (p.usedToday / p.dailyLimit) * 100) : 0
            return (
              <tr key={key} data-testid={`insights-provider-${key}`}>
                <td>
                  {p.label}
                  {status.primary === key && <span className="status-chip ok" style={{ marginLeft: 6 }}>Primary</span>}
                </td>
                <td>
                  <code>{p.model}</code>
                </td>
                <td className="num">
                  {p.usedToday.toLocaleString()}
                  {limited ? ` / ${p.dailyLimit.toLocaleString()}` : ' (no local limit)'}
                  {limited && (
                    <div
                      className="quota-bar"
                      role="progressbar"
                      aria-label={`${p.label} requests used today`}
                      aria-valuemin={0}
                      aria-valuemax={p.dailyLimit}
                      aria-valuenow={Math.min(p.usedToday, p.dailyLimit)}
                    >
                      <div className={fill >= 100 ? 'quota-fill full' : 'quota-fill'} style={{ width: `${fill}%` }} />
                    </div>
                  )}
                </td>
                <td>
                  {!p.configured ? (
                    <span className="status-chip">Not configured</span>
                  ) : p.available ? (
                    <span className="status-chip ok">Available</span>
                  ) : (
                    <span className="status-chip suspended">
                      {p.unavailableReason ?? 'Unavailable'}
                      {p.availableAt ? ` until ${fmtDateTime(p.availableAt)}` : ''}
                    </span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
