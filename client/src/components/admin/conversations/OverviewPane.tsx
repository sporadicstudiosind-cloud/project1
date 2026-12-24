import { fmtDateTime, relativeTime, type Loader } from '../shared'
import { BarChart, daysToBars, nf, Tile } from '../analytics/charts'
import { Loading, Section } from '../analytics/parts'
import type { ConvOverview } from './api'
import type { DetailTab } from './ConversationDetail'

const when = (t: number | null) => (t ? relativeTime(t) : '—')

/** `hasTab` hides shortcuts to detail tabs this account cannot open (Staff settings needs manage_settings). */
export function OverviewPane({ loader, onOpenUser, onTab, hasTab = () => true }: { loader: Loader<ConvOverview>; onOpenUser?: (id: number) => void; onTab: (t: DetailTab) => void; hasTab?: (t: DetailTab) => boolean }) {
  const d = loader.data
  if (!d) return <Loading error={loader.error} />
  const s = d.stats
  const c = d.conversation
  return (
    <div className="an-view" data-testid="admin-conversation-overview">
      <div className="an-tiles">
        <Tile label="Messages" value={s.messages} sub={`${nf(s.system)} system notices not counted`} />
        <Tile label="Last 7 days" value={s.last7} />
        <Tile label="Last 30 days" value={s.last30} />
        <Tile label="Members" value={s.members} />
        <Tile label="Files" value={s.files} />
        <Tile label="Flags" value={`${nf(s.flagsOpen)} open`} sub={`${nf(s.flagsTotal)} total`} />
        <Tile label="Hidden" value={s.hidden} sub="Hidden from members" />
        <Tile label="Deleted" value={s.deleted} sub="Deleted for everyone" />
      </div>
      <div className="an-charts">
        <BarChart title="Messages per day, last 30 days (UTC)" data={daysToBars(d.daily30)} unit="message" height={64} />
        <Section title="Top posters" note="Last 30 days, by messages sent.">
          {d.topPosters.length === 0 ? <p className="an-empty">Nobody posted in the last 30 days.</p> : (
            <ol className="an-rank">
              {d.topPosters.map((p) => (
                <li key={p.id}>
                  {onOpenUser
                    ? <button type="button" className="an-link" onClick={() => onOpenUser(p.id)}>{p.displayName}</button>
                    : <span>{p.displayName}</span>}
                  <span className="an-dim"> @{p.username}</span>
                  <span className="an-rank-n">{nf(p.count)}</span>
                </li>
              ))}
            </ol>
          )}
        </Section>
      </div>
      <Section title="Settings">
        <dl className="cv-dl">
          <dt>Type</dt><dd>{c.kind === 'dm' ? 'Direct message' : c.kind === 'group' ? 'Group' : c.kind === 'general' ? 'Site-wide channel (#general)' : c.kind === 'court' ? 'Private channel (owner and admins)' : c.kind === 'mods' ? 'Private channel (owner, admins, mods)' : 'Site-wide channel (Suggestion box)'}</dd>
          <dt>Slow mode</dt><dd>{c.slowModeSeconds > 0 ? `${c.slowModeSeconds} seconds between messages` : 'Off'}</dd>
          <dt>Chat theme</dt><dd>{c.theme ? `${c.theme}${c.themeByStaff ? ' (set by staff)' : ''}` : "Each member's own theme"}</dd>
          {c.isGlobal && <><dt>Global kind</dt><dd>{c.kind}</dd></>}
          <dt>Group photo</dt><dd>{c.avatarUrl ? <a href={c.avatarUrl} target="_blank" rel="noreferrer">View photo</a> : 'None'}</dd>
          {c.topic && <><dt>Topic</dt><dd>{c.topic}</dd></>}
          <dt>Created</dt>
          <dd>
            {fmtDateTime(c.createdAt)}
            {c.createdBy ? (
              <> by {onOpenUser
                ? <button type="button" className="an-link" onClick={() => onOpenUser(c.createdBy!.id)}>{c.createdBy.displayName ?? c.createdBy.username}</button>
                : (c.createdBy.displayName ?? c.createdBy.username)}</>
            ) : c.isGlobal ? ' by the system' : ' (creator account deleted)'}
          </dd>
          <dt>First message</dt><dd title={fmtDateTime(s.firstAt)}>{when(s.firstAt)}</dd>
          <dt>Last message</dt><dd title={fmtDateTime(s.lastAt)}>{when(s.lastAt)}</dd>
        </dl>
        <div className="cv-quick">
          <button type="button" className="btn small" onClick={() => onTab('transcript')}>Read transcript</button>
          {s.flagsTotal > 0 && <button type="button" className="btn small" onClick={() => onTab('moderation')}>Review flags</button>}
          {hasTab('settings') && <button type="button" className="btn small" onClick={() => onTab('settings')}>Staff settings</button>}
        </div>
      </Section>
    </div>
  )
}
