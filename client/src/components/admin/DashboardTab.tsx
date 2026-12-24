import { useEffect, useId } from 'react'
import { adminApi, type ActivityDay } from '../../adminApi'
import { onFlagEvent } from '../../modstate'
import type { AdminStats, AiModerationStatus, ModerationProvider, ProviderStatus } from '../../types'
import { EmptyState, Skeleton } from '../../ui'
import { fmtDateTime, SeverityChip, useLoader, type Loader } from './shared'
import type { AdminTab } from './AdminConsole'
import { BarChart, type BarDatum } from './feat/charts'
import {
  delta,
  deltaSr,
  deltaText,
  fmtUtcDay,
  fmtUtcDayLong,
  sumDays,
  type Delta,
  type MetricKey,
} from './feat/format'
import './feat/feat.css'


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

/** Stat cards that get a delta line versus yesterday (from the activity series). */
const TODAY_DELTA: Partial<Record<keyof AdminStats, { metric: MetricKey; goodWhenUp: boolean }>> = {
  messagesToday: { metric: 'messages', goodWhenUp: true },
  flagsToday: { metric: 'flags', goodWhenUp: false },
}

const WEEK_CARDS: { key: string; label: string; metric: MetricKey; goodWhenUp: boolean; average?: boolean }[] = [
  { key: 'messages', label: 'Messages, last 7 days', metric: 'messages', goodWhenUp: true },
  { key: 'signups', label: 'Sign-ups, last 7 days', metric: 'signups', goodWhenUp: true },
  { key: 'flags', label: 'Flags, last 7 days', metric: 'flags', goodWhenUp: false },
  { key: 'activeUsers', label: 'Average daily active users', metric: 'activeUsers', goodWhenUp: true, average: true },
]

const CHARTS: { key: MetricKey; title: string; unit: string; tone: 'accent' | 'online' | 'danger' | 'away'; hint: string }[] = [
  { key: 'messages', title: 'Messages per day', unit: 'messages', tone: 'accent', hint: 'Messages posted each UTC day.' },
  { key: 'signups', title: 'Sign-ups per day', unit: 'sign-ups', tone: 'online', hint: 'New accounts created each UTC day.' },
  { key: 'flags', title: 'Flags per day', unit: 'flags', tone: 'danger', hint: 'Moderation flags raised each UTC day.' },
  {
    key: 'activeUsers',
    title: 'Active users per day',
    unit: 'active users',
    tone: 'away',
    hint: 'Distinct people who sent at least one message that day.',
  },
]

const QUICK_LINKS: { tab: AdminTab; label: string }[] = [
  { tab: 'moderation', label: 'Review queue' },
  { tab: 'rules', label: 'Rules & filters' },
  { tab: 'signups', label: 'Sign-ups & invites' },
  { tab: 'users', label: 'Manage users' },
  { tab: 'conversations', label: 'Browse conversations' },
  { tab: 'ai', label: 'AI moderation' },
  { tab: 'audit', label: 'Audit log' },
]

/** Splits the series into the most recent half and the half before it. */
function periods(days: ActivityDay[]): { current: [number, number]; previous: [number, number] } {
  const half = Math.floor(days.length / 2)
  return { current: [days.length - half, days.length], previous: [days.length - 2 * half, days.length - half] }
}

function periodValue(days: ActivityDay[], metric: MetricKey, [from, to]: [number, number], average: boolean): number {
  const total = sumDays(days, metric, from, to)
  const len = Math.max(1, to - from)
  return average ? Math.round(total / len) : total
}

function DeltaLine({ d, goodWhenUp, period }: { d: Delta; goodWhenUp: boolean; period: string }) {
  const good = d.direction !== 'flat' && (d.direction === 'up') === goodWhenUp
  const cls = d.direction === 'flat' ? '' : good ? ' good' : ' bad'
  const arrow = d.direction === 'up' ? '▲' : d.direction === 'down' ? '▼' : '•'
  return (
    <span className={`feat-delta${cls}`}>
      <span aria-hidden="true">{arrow}</span>
      {deltaText(d)}
      <span className="feat-delta-sub">{period}</span>
      <span className="sr-only">{deltaSr(d, period)}</span>
    </span>
  )
}

/**
 * `hasTab` says which sections this account may open: links, quick actions and widgets for any other section are not
 * rendered (the open-flags list also needs review_flags on the server, which is what the Moderation section requires).
 */
/** trendsOnly: just the 7-day cards, 14-day charts and AI moderation status (1.5 Overview shows the rest itself). */
export function DashboardTab({ onTab, hasTab = () => true, trendsOnly = false }: { onTab: (tab: AdminTab) => void; hasTab?: (tab: string) => boolean; trendsOnly?: boolean }) {
  const stats: Loader<AdminStats> = useLoader(() => (trendsOnly ? Promise.resolve(null as unknown as AdminStats) : adminApi.stats()), [trendsOnly])
  const showFlags = hasTab('moderation') && !trendsOnly
  const flags = useLoader(() => (showFlags ? adminApi.flags('open', 1) : Promise.resolve(null)), [showFlags])
  const activity: Loader<{ days: ActivityDay[] }> = useLoader(() => adminApi.activity(14), [])

  useEffect(
    () =>
      onFlagEvent(() => {
        stats.reload()
        flags.reload()
        activity.reload()
      }),
    // The loaders' reload functions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const status: Loader<AiModerationStatus> = useLoader(() => adminApi.moderationStatus(), [])
  // No polling (D1 budget): loads when the tab opens; the Refresh button reloads.

  const days = activity.data?.days ?? []
  const { current, previous } = periods(days)
  const latest = flags.data?.flags.slice(0, 5) ?? []
  const quickLinks = QUICK_LINKS.filter((q) => hasTab(q.tab))

  const todayDelta = (key: keyof AdminStats): Delta | null => {
    const spec = TODAY_DELTA[key]
    if (!spec || days.length < 2) return null
    const last = days[days.length - 1][spec.metric]
    const prev = days[days.length - 2][spec.metric]
    return delta(last, prev)
  }

  return (
    <div className="admin-dashboard">
      <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn small" data-testid="dashboard-refresh" onClick={() => { stats.reload(); activity.reload(); status.reload() }}>Refresh</button>
      </div>
      {stats.error && <div className="form-error">{stats.error}</div>}
      {!trendsOnly && <div className="stat-grid feat-stat-grid">
        {STAT_LABELS.map((s) => {
          const d = todayDelta(s.key)
          const spec = TODAY_DELTA[s.key]
          return (
            <div className="stat-card" key={s.key} data-testid={`stat-${s.key}`}>
              <span className="stat-label">{s.label}</span>
              <span className="stat-value">{stats.data ? stats.data[s.key].toLocaleString() : '—'}</span>
              {d && spec && <DeltaLine d={d} goodWhenUp={spec.goodWhenUp} period="vs yesterday" />}
            </div>
          )
        })}
      </div>}

      <h3 className="feat-section-title">Last 7 days</h3>
      {activity.error && <div className="form-error">Activity: {activity.error}</div>}
      <div className="stat-grid feat-stat-grid feat-week-grid" data-testid="admin-week-cards">
        {WEEK_CARDS.map((c) => {
          const value = periodValue(days, c.metric, current, !!c.average)
          const prev = periodValue(days, c.metric, previous, !!c.average)
          const d = delta(value, prev)
          return (
            <div className="stat-card" key={c.key} data-testid={`activity-week-${c.key}`}>
              <span className="stat-label">{c.label}</span>
              <span className="stat-value">{activity.data ? value.toLocaleString() : activity.loading ? '…' : '—'}</span>
              {activity.data && <DeltaLine d={d} goodWhenUp={c.goodWhenUp} period="vs prior 7 days" />}
            </div>
          )
        })}
      </div>

      <div className="feat-charts" data-testid="admin-activity-charts">
        {CHARTS.map((c) => (
          <ActivityChart
            key={c.key}
            metric={c.key}
            title={c.title}
            unit={c.unit}
            tone={c.tone}
            hint={c.hint}
            days={days}
            loading={activity.loading && !activity.data}
          />
        ))}
      </div>

      <ModerationStatusPanel status={status} onSettings={hasTab('ai') ? () => onTab('ai') : undefined} />

      <div className="admin-grid-2">
        {showFlags && (
        <section className="admin-panel">
          <div className="panel-head">
            <h3>Latest open flags</h3>
            <button type="button" className="btn small ghost" onClick={() => onTab('moderation')}>
              View queue
            </button>
          </div>
          {flags.error && <div className="form-error">{flags.error}</div>}
          {!flags.loading && latest.length === 0 && !flags.error && (
            <EmptyState title="No open flags" body="Nothing is waiting for review." />
          )}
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
        )}

        {quickLinks.length > 0 && !trendsOnly && (
        <section className="admin-panel">
          <div className="panel-head">
            <h3>Quick actions</h3>
          </div>
          <div className="quick-links">
            {quickLinks.map((q) => (
              <button key={q.tab} type="button" className="btn" onClick={() => onTab(q.tab)}>
                {q.label}
              </button>
            ))}
          </div>
        </section>
        )}
      </div>
    </div>
  )
}

function ActivityChart({
  metric,
  title,
  unit,
  tone,
  hint,
  days,
  loading,
}: {
  metric: MetricKey
  title: string
  unit: string
  tone: 'accent' | 'online' | 'danger' | 'away'
  hint: string
  days: ActivityDay[]
  loading: boolean
}) {
  const headingId = useId()
  const total = sumDays(days, metric, 0, days.length)
  const data: BarDatum[] = days.map((d) => ({
    key: d.date,
    label: fmtUtcDay(d.date),
    longLabel: fmtUtcDayLong(d.date),
    value: d[metric],
  }))
  return (
    <section className="admin-panel feat-chart-panel" aria-labelledby={headingId} data-testid={`chart-${metric}`}>
      <div className="panel-head">
        <h3 id={headingId}>{title}</h3>
        {days.length > 0 && <span className="muted-text">{total.toLocaleString()} in {days.length} days</span>}
      </div>
      <p className="feat-chart-caption">{hint}</p>
      {loading ? (
        <Skeleton w="100%" h={180} radius={10} />
      ) : days.length === 0 ? (
        <p className="feat-chart-caption">No activity data yet.</p>
      ) : (
        <BarChart title={title} data={data} tone={tone} unit={unit} />
      )}
    </section>
  )
}

function ModerationStatusPanel({ status, onSettings }: { status: Loader<AiModerationStatus>; onSettings?: () => void }) {
  const data = status.data
  return (
    <section className="admin-panel" data-testid="admin-ai-status">
      <div className="panel-head">
        <h3>AI moderation</h3>
        {onSettings && (
          <button type="button" className="btn small ghost" onClick={onSettings}>
            Settings
          </button>
        )}
      </div>
      {status.error && <div className="form-error">{status.error}</div>}
      {!data && !status.error && <Skeleton w="100%" h={72} radius={10} />}
      {data && (
        <>
          {!data.active && (
            <p className="form-error admin-inline-note">Moderation is inactive: it is disabled or no provider has an API key.</p>
          )}
          <div className="provider-status-grid">
            {(Object.entries(data.providers) as [ModerationProvider, ProviderStatus | undefined][])
              .filter((entry): entry is [ModerationProvider, ProviderStatus] => !!entry[1]?.configured)
              .map(([key, provider]) => (
                <ProviderStatusCard key={key} name={key} provider={provider} primary={data.primary === key} />
              ))}
          </div>
          {Object.values(data.providers).some((p) => p && !p.configured) && (
            <p className="help-text">Not set up: {Object.values(data.providers).filter((p) => p && !p.configured).map((p) => p!.label).join(', ')}. Adding a key for one in Settings gives scanning more room each day.</p>
          )}
          <div className={data.pending > 0 ? 'backlog warn' : 'backlog'} data-testid="admin-ai-backlog" data-pending={data.pending}>
            <strong>
              Backlog: {data.pending.toLocaleString()} {data.pending === 1 ? 'message' : 'messages'} waiting to be scanned
            </strong>
            <span className="help-text">
              Messages stay visible while waiting; they're scanned as soon as a provider can take them, and dropped from the queue after 7 days. Batch size {data.batchSize}.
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
            {provider.availableAt ? `. ${provider.failing ? 'Next try' : 'Back'} ${fmtDateTime(provider.availableAt)}` : ''}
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
