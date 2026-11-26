import { can } from './access'
import { useEffect, useState } from 'react'
import { req } from '../../api'
import type { Me } from '../../types'
import '../../userstats.css'

interface Stats {
  user: { createdAt: number; lastSeen: number | null; strikes: number }
  messages: { total: number; last7: number; last30: number; firstAt: number | null; lastAt: number | null; deleted: number; edits: number; commands: number }
  media: { photos: number; gifs: number; voice: number }
  reactions: { given: number; received: number }
  social: { people: number; dms: number; groups: number; groupsStarted: number }
  moderation: { flags: number; open: number; upheld: number }
  badges: string[]
  daily: { day: number; count: number }[]
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
const fmtDate = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const dayName = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

function Tile({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div className="us-tile">
      <span className="us-value">{value}</span>
      <span className="us-label">{label}</span>
      {sub && <span className="us-sub">{sub}</span>}
    </div>
  )
}

/** 14-day messages chart: one series, thin rounded bars, hover/focus tooltip, table for screen readers. */
function Activity({ days }: { days: Stats['daily'] }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...days.map((d) => d.count))
  const W = 280, H = 72, gap = 2, bw = (W - gap * (days.length - 1)) / days.length
  const h = hover != null ? days[hover] : null
  return (
    <figure className="us-chart">
      <figcaption className="us-chart-title">Messages, last 14 days</figcaption>
      <div className="us-chart-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label={`Messages per day over 14 days, peak ${max}`}>
          <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} className="us-axis" />
          {days.map((d, i) => {
            const bh = d.count ? Math.max(3, (d.count / max) * (H - 6)) : 0
            const x = i * (bw + gap)
            return (
              <g key={d.day}>
                <rect x={x} y={0} width={bw} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
                {bh > 0 && (
                  <path
                    className={`us-bar${hover === i ? ' is-hover' : ''}`}
                    d={`M${x},${H} V${H - bh + 4} Q${x},${H - bh} ${x + 4},${H - bh} H${x + bw - 4} Q${x + bw},${H - bh} ${x + bw},${H - bh + 4} V${H} Z`}
                    pointerEvents="none"
                  />
                )}
              </g>
            )
          })}
        </svg>
        {h && (
          <div
            className="us-tip"
            role="status"
            style={
              hover! >= days.length - 3
                ? { right: 0 }
                : hover! <= 2
                  ? { left: 0 }
                  : { left: `${((hover! + 0.5) / days.length) * 100}%`, transform: 'translateX(-50%)' }
            }
          >
            <strong>{h.count}</strong> {h.count === 1 ? 'message' : 'messages'} · {dayName(h.day)}
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>Messages per day</caption>
        <tbody>{days.map((d) => <tr key={d.day}><th scope="row">{dayName(d.day)}</th><td>{d.count}</td></tr>)}</tbody>
      </table>
    </figure>
  )
}

/** Admin user drawer: owner-only statistics for one account. */
export function AdminUserStats({ me, userId, onOpenFull }: { me: Me; userId: number; onOpenFull?: () => void }) {
  const [s, setS] = useState<Stats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const owner = can(me, 'view_analytics') // owner always; others if granted in Roles & permissions
  useEffect(() => {
    if (!owner) return
    let live = true
    setS(null)
    req<Stats>('GET', `/admin/users/${userId}/stats`).then((r) => live && setS(r)).catch((e: Error) => live && setError(e.message))
    return () => { live = false }
  }, [owner, userId])
  if (!owner) return null
  return (
    <section className="drawer-section us" data-testid="admin-user-stats">
      <h4>Statistics</h4>
      {error && <div className="form-error">{error}</div>}
      {!s && !error && <div className="us-skel" aria-busy="true" />}
      {s && (
        <>
          <div className="us-grid">
            <Tile label="Messages" value={s.messages.total} sub={`${s.messages.last7} this week · ${s.messages.last30} this month`} />
            <Tile label="People talked to" value={s.social.people} sub={`${plural(s.social.dms, 'DM')} · ${plural(s.social.groups, 'group')}`} />
            <Tile label="Reactions" value={s.reactions.received} sub={`received · ${s.reactions.given} given`} />
            <Tile label="Media" value={s.media.photos + s.media.gifs + s.media.voice} sub={`${s.media.photos} photos · ${s.media.gifs} GIFs · ${s.media.voice} voice`} />
            <Tile label="Groups started" value={s.social.groupsStarted} />
            <Tile label="Edits" value={s.messages.edits} sub={`${s.messages.deleted} deleted · ${s.messages.commands} commands`} />
            <Tile label="Flags" value={s.moderation.flags} sub={`${s.moderation.open} open · ${s.moderation.upheld} upheld · ${s.user.strikes} strikes`} />
            <Tile label="Badges" value={s.badges.length ? s.badges.join(' ') : '—'} />
          </div>
          <Activity days={s.daily} />
          <dl className="us-dates">
            <div><dt>Joined</dt><dd>{fmtDate(s.user.createdAt)}</dd></div>
            <div><dt>First message</dt><dd>{fmtDate(s.messages.firstAt)}</dd></div>
            <div><dt>Last message</dt><dd>{fmtDate(s.messages.lastAt)}</dd></div>
          </dl>
          {onOpenFull && (
            <button type="button" className="btn small" data-testid="open-full-analytics" onClick={onOpenFull}>
              Open full analytics
            </button>
          )}
        </>
      )}
    </section>
  )
}
