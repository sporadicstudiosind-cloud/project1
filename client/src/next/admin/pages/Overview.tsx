import { useEffect, useRef, useState } from 'react'
import { Button } from '../../../ds'
import { adminApi } from '../../../adminApi'
import { can } from '../../../components/admin/access'
import type { Me } from '../../../types'
import { xApi } from '../api'
import { Card, Chip, NotAvailable, Problem, num, useLoad } from '../kit'

const LIVE_EVERY_MS = 30_000

export function Overview({ me, go, hasKey }: { me: Me; go: (k: string) => void; hasKey: (k: string) => boolean }) {
  const stats = useLoad(() => adminApi.stats(), [])
  const activity = useLoad(() => adminApi.activity(14), [])
  const live = useLoad(() => xApi.live(), [])
  const liveReload = useRef(live.reload)
  liveReload.current = live.reload

  // The live view refreshes slowly and only while this tab is visible, to spare the database.
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') liveReload.current() }, LIVE_EVERY_MS)
    return () => window.clearInterval(t)
  }, [])

  const s = stats.data
  const days = activity.data?.days ?? []
  const max = Math.max(1, ...days.map((d) => d.messages))
  const [metric, setMetric] = useState<'messages' | 'signups' | 'flags' | 'activeUsers'>('messages')
  const mMax = Math.max(1, ...days.map((d) => d[metric]))
  const refreshAll = () => { stats.reload(); activity.reload(); live.reload() }

  return (
    <div className="adm-stack">
      <Card
        title="Right now"
        hint="Live numbers, refreshed every 30 seconds."
        actions={<Button size="sm" variant="secondary" data-testid="dashboard-refresh" onClick={refreshAll}>Refresh</Button>}
      >
        {live.missing ? <NotAvailable what="The live view" /> : live.error ? <Problem message={live.error} onRetry={live.reload} /> : (
          <div className="adm-grid" data-testid="admin-live">
            <div className="adm-tile"><b>{live.data ? num(live.data.online) : '-'}</b><span>people online</span></div>
            <div className="adm-tile"><b>{live.data ? num(live.data.activeChats) : '-'}</b><span>chats active</span></div>
            <div className="adm-tile"><b>{live.data ? num(live.data.msgsPerMin) : '-'}</b><span>messages a minute</span></div>
          </div>
        )}
      </Card>

      <Card title="The site" hint="Totals, and what needs staff attention.">
        {stats.error && <Problem message={stats.error} onRetry={stats.reload} />}
        {s && (
          <div className="adm-grid">
            <Tile k="users" n={s.users} label="people" />
            <Tile k="conversations" n={s.conversations} label="chats" />
            <Tile k="messages" n={s.messages} label="messages ever" />
            <Tile k="messagesToday" n={s.messagesToday} label="messages today" />
            <Tile k="openFlags" n={s.openFlags} label="waiting for review" alert={s.openFlags > 0} onClick={hasKey('moderation') ? () => go('moderation') : undefined} />
            <Tile k="flagsToday" n={s.flagsToday} label="flags today" />
            <Tile k="bannedUsers" n={s.bannedUsers} label="banned" />
            <Tile k="suspendedUsers" n={s.suspendedUsers} label="suspended" />
          </div>
        )}
        {!s && !stats.error && <p className="adm-sub">Loading...</p>}
      </Card>

      <Card
        title="Last 14 days"
        actions={
          <div className="adm-pills" role="group" aria-label="Metric">
            {(['messages', 'signups', 'flags', 'activeUsers'] as const).map((m) => (
              <button key={m} type="button" className="adm-pill" aria-pressed={metric === m} onClick={() => setMetric(m)}>
                {m === 'activeUsers' ? 'active people' : m === 'signups' ? 'sign-ups' : m}
              </button>
            ))}
          </div>
        }
      >
        {activity.error ? <Problem message={activity.error} onRetry={activity.reload} /> : (
          <div className="adm-bars" role="img" aria-label={`${metric} for the last 14 days`} data-testid="admin-activity-charts">
            {days.map((d) => (
              <i key={d.date} tabIndex={0} data-tip={`${new Date(d.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}: ${num(d[metric])}`}
                style={{ height: `${Math.max(4, (d[metric] / (metric === 'messages' ? max : mMax)) * 100)}%` }} />
            ))}
          </div>
        )}
        {days.length > 0 && <span className="adm-sub">Busiest day: {num(Math.max(...days.map((d) => d[metric])))} {metric === 'activeUsers' ? 'active people' : metric}</span>}
      </Card>

      <Card title="Jump to">
        <div className="adm-row">
          {hasKey('moderation') && <Button variant="secondary" onClick={() => go('moderation')}>Review the inbox</Button>}
          {hasKey('users') && <Button variant="secondary" onClick={() => go('users')}>Find a person</Button>}
          {hasKey('system') && <Button variant="secondary" onClick={() => go('system')}>Database budget</Button>}
          {hasKey('audit') && <Button variant="secondary" onClick={() => go('audit')}>Audit log</Button>}
          {can(me, 'view_dashboard') && s && s.bannedUsers + s.suspendedUsers > 0 && <Chip tone="warn">{s.bannedUsers + s.suspendedUsers} people under a sanction</Chip>}
        </div>
      </Card>
    </div>
  )
}

function Tile({ k, n, label, alert, onClick }: { k: string; n: number; label: string; alert?: boolean; onClick?: () => void }) {
  const inner = (<><b>{num(n)}</b><span>{label}</span></>)
  return onClick ? (
    <button type="button" className={`adm-tile${alert ? ' adm-tile--alert' : ''}`} data-testid={`stat-${k}`} onClick={onClick} style={{ textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer' }}>{inner}</button>
  ) : (
    <div className={`adm-tile${alert ? ' adm-tile--alert' : ''}`} data-testid={`stat-${k}`}>{inner}</div>
  )
}
