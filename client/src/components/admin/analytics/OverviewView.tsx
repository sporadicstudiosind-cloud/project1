import { useState } from 'react'
import { req } from '../../../api'
import { useLoader } from '../shared'
import { BarChart, daysToBars, HBars, hoursToBars, fmtBytes, nf, Tile } from './charts'
import { Loading, Section } from './parts'
import { analyticsApi, type Overview } from './types'

const CAT = (c: string) => c.replace(/[_-]+/g, ' ').replace(/^\w/, (x) => x.toUpperCase())
const RANGES = [7, 30, 90]

export function OverviewView({ onOpenUser, onOpenConversation }: { onOpenUser: (id: number) => void; onOpenConversation: (id: number) => void }) {
  const [days, setDays] = useState(30)
  const { data: o, error } = useLoader(() => req<Overview>('GET', analyticsApi.overview(days)), [days])
  return (
    <div className="an-view" data-testid="analytics-overview">
      <div className="an-bar-row">
        <p className="an-note">Site-wide activity. All days and hours are UTC. Counts only: no message text is shown here.</p>
        <div className="an-seg" role="group" aria-label="Period">
          {RANGES.map((d) => (
            <button key={d} type="button" className={d === days ? 'on' : ''} aria-pressed={d === days} onClick={() => setDays(d)}>{d} days</button>
          ))}
        </div>
      </div>
      {!o ? <Loading error={error} /> : (
        <>
          <div className="an-tiles">
            <Tile label="Accounts" value={o.totals.users} sub={`${nf(o.totals.newUsers)} new in ${o.days}d · ${o.totals.bannedUsers} banned`} />
            <Tile label="Active today" value={o.totals.activeToday} sub={`${nf(o.totals.active7)} in 7d · ${nf(o.totals.active30)} in 30d`} />
            <Tile label="Messages" value={o.totals.messages} sub={`${nf(o.totals.messagesPeriod)} in ${o.days}d`} />
            <Tile label="Groups" value={o.totals.groups} sub={`${nf(o.totals.dms)} DMs`} />
            <Tile label="Files" value={o.totals.files} sub={o.totals.storedBytes == null ? 'size not measured (object storage)' : `${fmtBytes(o.totals.storedBytes)} stored`} />
            <Tile label="Voice notes" value={o.totals.voiceNotes} />
            <Tile label="Open flags" value={o.moderation.openAllTime} sub={`${o.moderation.total} in ${o.days}d`} />
            <Tile label="Blocklist" value={o.totals.blocklist} sub="custom entries" />
          </div>

          <div className="an-charts">
            <BarChart title="Messages per day" data={daysToBars(o.messagesPerDay)} unit="message" />
            <BarChart title="New signups per day" data={daysToBars(o.signupsPerDay)} unit="signup" />
            <BarChart title="Flags per day" data={daysToBars(o.flagsPerDay)} unit="flag" />
            <BarChart title="Audit actions per day" data={daysToBars(o.auditPerDay)} unit="action" />
            <BarChart title="Activity by hour (UTC)" data={hoursToBars(o.hourly)} unit="message" height={96} ticks={[0, 6, 12, 18, 23]} />
          </div>

          <div className="an-two">
            <Section title={`Most active people, ${o.days} days`}>
              {o.topUsers.length === 0 ? <p className="an-empty">No messages in this period.</p> : (
                <div className="an-table-wrap">
                  <table className="admin-table an-table">
                    <thead><tr><th>Person</th><th className="num">Messages</th><th className="num">Flags</th></tr></thead>
                    <tbody>
                      {o.topUsers.map((u) => (
                        <tr key={u.id}>
                          <td><button type="button" className="an-link" onClick={() => onOpenUser(u.id)}>{u.displayName}</button> <span className="an-dim">@{u.username}</span></td>
                          <td className="num">{nf(u.count)}</td><td className="num">{u.flags}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
            <Section title={`Most active conversations, ${o.days} days`}>
              {o.topConversations.length === 0 ? <p className="an-empty">No messages in this period.</p> : (
                <div className="an-table-wrap">
                  <table className="admin-table an-table">
                    <thead><tr><th>Conversation</th><th className="num">Messages</th><th className="num">Flags</th></tr></thead>
                    <tbody>
                      {o.topConversations.map((c) => (
                        <tr key={c.id}>
                          <td><button type="button" className="an-link" onClick={() => onOpenConversation(c.id)}>{c.name}</button> <span className="an-dim">{c.isGeneral ? '#general' : c.isSuggestionBox ? 'suggestion box' : c.type === 'dm' ? 'DM' : 'group'}</span></td>
                          <td className="num">{nf(c.count)}</td><td className="num">{c.flags}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
          </div>

          <Section title={`Moderation, ${o.days} days`}>
            <div className="an-tiles an-tiles-sm">
              <Tile label="Flags raised" value={o.moderation.total} />
              <Tile label="Open" value={o.moderation.open} />
              <Tile label="Upheld" value={o.moderation.upheld} />
              <Tile label="Dismissed" value={o.moderation.dismissed} />
            </div>
            <div className="an-charts an-charts-3">
              <HBars title="By category" unit="flag" rows={o.moderation.byCategory.map((c) => ({ key: c.category, label: CAT(c.category), value: c.count }))} />
              <HBars title="By source" unit="flag" rows={[
                { key: 'ai', label: 'AI scan', value: o.moderation.bySource.ai },
                { key: 'report', label: 'User report', value: o.moderation.bySource.report },
                { key: 'admin', label: 'Admin', value: o.moderation.bySource.admin },
              ]} />
              <HBars title="AI requests today, by provider" unit="request" caption="resets at each provider's own midnight" rows={o.aiUsage.map((p) => ({
                key: p.provider, label: p.dailyLimit ? `${p.label} (limit ${nf(p.dailyLimit)})` : p.label, value: p.usedToday, note: p.configured ? undefined : 'not configured',
              }))} />
            </div>
          </Section>
        </>
      )}
    </div>
  )
}
