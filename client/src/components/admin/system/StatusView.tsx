import { useEffect, useState } from 'react'
import { Icon } from '../../Icon'
import { toast } from '../../../ui'
import { errorMessage } from '../../../api'
import { fmtDateTime, relativeTime, useLoader } from '../shared'
import { fmtBytes, nf, Tile } from '../analytics/charts'
import { Section } from '../analytics/parts'
import { systemApi, type SystemStatus, type WakeJob } from './types'
import { D1UsageCard } from './D1Usage'

const REFRESH_MS = 30_000
const at = (t: number | null) => (t ? `${fmtDateTime(t)} (${relativeTime(t)})` : '—')
const dur = (s: number) => (s >= 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m ${s % 60}s`)

function Ok({ on, yes = 'Configured', no = 'Not set' }: { on: boolean; yes?: string; no?: string }) {
  return <span className={`sy-ok ${on ? 'is-on' : 'is-off'}`}><span aria-hidden="true">{on ? '✓' : '✕'}</span> {on ? yes : no}</span>
}

const JOBS: { job: WakeJob; label: string; hint: (s: SystemStatus) => string; count: (s: SystemStatus) => string }[] = [
  { job: 'moderation', label: 'Moderation backlog', hint: () => 'Classifies waiting messages now.', count: (s) => `${nf(s.jobs.moderationBacklog)} waiting` },
  { job: 'scheduled', label: 'Scheduled messages', hint: () => 'Delivers anything that is due.', count: (s) => `${nf(s.jobs.scheduledPending)} pending${s.jobs.nextScheduledAt ? ` · next ${relativeTime(s.jobs.nextScheduledAt)}` : ''}` },
  { job: 'voice', label: 'Voice auto-delete', hint: () => 'Removes expired voice notes now.', count: (s) => (s.jobs.voiceRetentionHours > 0 ? `keeps ${s.jobs.voiceRetentionHours} h` : 'retention off') },
]

export function StatusView() {
  const { data: s, error, reload } = useLoader(systemApi.status, [])
  const [busy, setBusy] = useState<WakeJob | null>(null)

  // Refresh every 30 s while this view is mounted and the tab is visible.
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') reload() }, REFRESH_MS)
    return () => clearInterval(id)
  }, [reload])

  async function wake(job: WakeJob, label: string) {
    setBusy(job)
    try {
      await systemApi.wake(job)
      toast.success(`${label}: run requested`, { testid: `system-wake-toast-${job}` })
      reload()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  if (!s) return error ? <div className="form-error" role="alert">{error}</div> : <div className="an-skel" aria-busy="true" aria-label="Loading status" />
  const d = s.deploy
  return (
    <div className="an-view" data-testid="system-status">
      <p className="an-note">Refreshes every 30 seconds while this tab is open. Booleans only: no keys or secrets are ever shown here.</p>
      {error && <div className="form-error" role="alert">{error}</div>}

      <D1UsageCard />

      <Section title="Deploy">
        {s.runtime === 'workers' ? (
          <div className="an-tiles">
            <Tile label="Version" value={d.versionId ? d.versionId.slice(0, 8) : 'unknown'} sub={d.versionTag ? `tag ${d.versionTag}` : 'no tag'} />
            <Tile label="Deployed" value={d.deployedAt ? relativeTime(d.deployedAt) : 'unknown'} sub={d.deployedAt ? fmtDateTime(d.deployedAt) : undefined} />
            <Tile label="Runtime" value="Cloudflare Workers" />
          </div>
        ) : (
          <div className="an-tiles">
            <Tile label="Version" value={d.version ?? 'unknown'} />
            <Tile label="Started" value={d.startedAt ? relativeTime(d.startedAt) : '—'} sub={d.uptimeSec != null ? `up ${dur(d.uptimeSec)}` : undefined} />
            <Tile label="Node" value={d.nodeVersion ?? '—'} />
            <Tile label="Memory" value={d.memory ? fmtBytes(d.memory.rss) : '—'} sub={d.memory ? `${fmtBytes(d.memory.heapUsed)} heap` : undefined} />
          </div>
        )}
      </Section>

      <Section title="Realtime">
        <div className="an-tiles">
          <Tile label="Open sockets" value={s.realtime.connections} />
          <Tile label="Online people" value={s.realtime.onlineUsers} />
          <Tile label="Staff sockets" value={s.realtime.staffSockets} />
          {s.realtime.pendingReceipts != null && <Tile label="Receipts waiting" value={s.realtime.pendingReceipts} sub="flushed to the database in batches" />}
          {s.realtime.hubStartedAt && <Tile label="Hub started" value={relativeTime(s.realtime.hubStartedAt)} sub={fmtDateTime(s.realtime.hubStartedAt)} />}
        </div>
      </Section>

      <Section title="Background jobs" note={s.jobs.nextAlarmAt ? `Next hub alarm: ${at(s.jobs.nextAlarmAt)}` : undefined}>
        <div className="an-table-wrap">
          <table className="admin-table an-table" data-testid="system-jobs">
            <thead><tr><th>Job</th><th>State</th><th><span className="sr-only">Action</span></th></tr></thead>
            <tbody>
              {JOBS.map((j) => (
                <tr key={j.job}>
                  <td><strong>{j.label}</strong><div className="an-dim">{j.hint(s)}</div></td>
                  <td>{j.count(s)}</td>
                  <td className="num">
                    <button type="button" className="btn" disabled={busy !== null} data-testid={`system-wake-${j.job}`} onClick={() => void wake(j.job, j.label)}>
                      {busy === j.job ? 'Running…' : 'Run now'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Services">
        <ul className="sy-services" data-testid="system-services">
          {s.services.aiProviders.map((p) => (
            <li key={p.name}>
              <span className="sy-svc-name">{p.label}</span>
              <Ok on={p.configured && p.available} yes="Ready" no={p.configured ? `Unavailable${p.reason ? `: ${p.reason}` : ''}` : 'Not configured'} />
              {p.configured && <span className="an-dim">{nf(p.usedToday)}{p.dailyLimit ? ` / ${nf(p.dailyLimit)}` : ''} today</span>}
            </li>
          ))}
          <li><span className="sy-svc-name">Web Push (VAPID)</span><Ok on={s.services.push} /></li>
          <li><span className="sy-svc-name">GIF search (KLIPY)</span><Ok on={s.services.gifs} /></li>
          {s.services.workersAiBinding != null && <li><span className="sy-svc-name">Workers AI binding</span><Ok on={s.services.workersAiBinding} yes="Bound" no="Missing" /></li>}
          <li><span className="sy-svc-name">File storage</span><span className="sy-ok is-on">{s.services.storageDriver}</span></li>
          <li><span className="sy-svc-name">Maintenance mode</span><span className={`sy-ok ${s.services.maintenance ? 'is-warn' : 'is-on'}`}><span aria-hidden="true">{s.services.maintenance ? '!' : '✓'}</span> {s.services.maintenance ? 'On (non-admins are blocked)' : 'Off'}</span></li>
        </ul>
      </Section>

      <Section title="Cloudflare free plan limits" note="Reference values, not live usage. See the dashboard for what you have used.">
        <div className="an-table-wrap">
          <table className="admin-table an-table" data-testid="system-limits">
            <thead><tr><th>Resource</th><th>Limit</th><th>Notes</th></tr></thead>
            <tbody>{s.limits.items.map((i) => <tr key={i.name}><td>{i.name}</td><td className="nowrap">{i.limit}</td><td className="an-dim">{i.note}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="sy-link">
          <a className="btn" href={s.limits.dashboardUrl} target="_blank" rel="noopener" data-testid="system-cf-link"><Icon name="link" size={16} /> Open Cloudflare dashboard</a>
        </p>
      </Section>
    </div>
  )
}
