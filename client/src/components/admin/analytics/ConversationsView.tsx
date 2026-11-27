import { useEffect, useState } from 'react'
import { req } from '../../../api'
import { Pager, StatusChip, useLoader, fmtDateTime } from '../shared'
import { BarChart, daysToBars, HeatmapChart, nf, Tile } from './charts'
import { ago, FlagList, Loading, Section, when } from './parts'
import { analyticsApi, type ConvDetail, type ConvList, type ConvSort } from './types'

const SORTS: { key: ConvSort; label: string }[] = [
  { key: 'active', label: 'Most active' },
  { key: 'recent', label: 'Latest activity' },
  { key: 'members', label: 'Most members' },
  { key: 'flags', label: 'Most flags' },
  { key: 'created', label: 'Newest' },
]
const typeLabel = (t: string, box: boolean, general?: boolean) => (general ? '#general' : box ? 'Suggestion box' : t === 'dm' ? 'DM' : 'Group')

function ConversationList({ onOpen }: { onOpen: (id: number) => void }) {
  const [sort, setSort] = useState<ConvSort>('active')
  const [days, setDays] = useState(30)
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  useEffect(() => { const t = setTimeout(() => { setQ(input.trim()); setPage(1) }, 300); return () => clearTimeout(t) }, [input])
  const { data, error } = useLoader(() => req<ConvList>('GET', analyticsApi.conversations(sort, days, q, page)), [sort, days, q, page])
  return (
    <div className="an-view" data-testid="analytics-conversations">
      <div className="an-controls">
        <input className="input" type="search" placeholder="Search by name or member" aria-label="Search conversations" value={input} onChange={(e) => setInput(e.target.value)} />
        <label className="an-field">Sort
          <select className="input" value={sort} onChange={(e) => { setSort(e.target.value as ConvSort); setPage(1) }}>
            {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
        <label className="an-field">Period
          <select className="input" value={days} onChange={(e) => { setDays(Number(e.target.value)); setPage(1) }}>
            {[7, 30, 90].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </label>
      </div>
      <p className="an-note">Counts only. Message text is not shown here; transcripts stay in the Conversations tab, where every view is logged.</p>
      {!data ? <Loading error={error} /> : (
        <>
          <div className="an-table-wrap">
            <table className="admin-table an-table">
              <thead>
                <tr><th>Conversation</th><th>Type</th><th className="num">Members</th><th className="num">Messages ({days}d)</th><th>Last activity</th><th className="num">Flags</th></tr>
              </thead>
              <tbody>
                {data.conversations.map((c) => (
                  <tr key={c.id}>
                    <td><button type="button" className="an-link" onClick={() => onOpen(c.id)}>{c.name}</button></td>
                    <td>{typeLabel(c.type, c.isSuggestionBox, c.isGeneral)}</td>
                    <td className="num">{nf(c.members)}</td>
                    <td className="num">{nf(c.messages)}</td>
                    <td className="nowrap" title={ago(c.lastActivity)}>{when(c.lastActivity)}</td>
                    <td className="num">{c.flags}{c.openFlags > 0 && <span className="an-open"> ({c.openFlags} open)</span>}</td>
                  </tr>
                ))}
                {data.conversations.length === 0 && <tr><td colSpan={6} className="an-empty">No conversations match.</td></tr>}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      )}
    </div>
  )
}

function ConversationDetailView({ id, onBack, onOpenUser }: { id: number; onBack: () => void; onOpenUser: (id: number) => void }) {
  const { data: d, error } = useLoader(() => req<ConvDetail>('GET', analyticsApi.conversation(id)), [id])
  return (
    <div className="an-view" data-testid="analytics-conversation-detail">
      <button type="button" className="btn small ghost an-back" onClick={onBack}>← All conversations</button>
      {!d ? <Loading error={error} /> : (
        <>
          <header className="an-head">
            <h3 className="an-title">{d.conversation.name}</h3>
            <StatusChip tone="accent">{typeLabel(d.conversation.type, d.conversation.isSuggestionBox, d.conversation.isGeneral)}</StatusChip>
            {d.conversation.slowModeSeconds > 0 && <StatusChip tone="warning">Slow mode {d.conversation.slowModeSeconds}s</StatusChip>}
          </header>
          <p className="an-note">
            Created {fmtDateTime(d.conversation.createdAt)}{d.conversation.createdBy ? ` by ${d.conversation.createdBy.name ?? 'a deleted account'}` : ''}
            {' · '}Theme: {d.conversation.theme ?? 'default'}{d.conversation.themeByStaff ? ' (set by staff)' : ''}
            {' · '}Counts and flagged excerpts only.
          </p>
          <div className="an-tiles">
            <Tile label="Messages" value={d.counts.messages} sub={`${nf(d.counts.last30)} in 30d · ${d.counts.deleted} deleted`} />
            <Tile label="Members" value={d.conversation.memberCount} />
            <Tile label="Reactions" value={d.counts.reactions} />
            <Tile label="Pinned" value={d.counts.pinned} />
            <Tile label="Media" value={d.media.photos + d.media.gifs + d.media.voice + d.media.otherFiles} sub={`${d.media.photos} photos · ${d.media.gifs} GIFs · ${d.media.voice} voice · ${d.media.otherFiles} files`} />
            <Tile label="Flags" value={d.moderation.flags} sub={`${d.moderation.open} open`} />
            <Tile label="First message" value={when(d.counts.firstAt)} />
            <Tile label="Last message" value={when(d.counts.lastAt)} />
          </div>
          <div className="an-charts">
            <BarChart title="Messages per day, last 30 days" data={daysToBars(d.daily30)} unit="message" />
            <HeatmapChart title="Activity by weekday and hour" cells={d.heatmap.cells} days={d.heatmap.days} />
          </div>
          <div className="an-two">
            <Section title="Top posters">
              {d.topPosters.length === 0 ? <p className="an-empty">No messages yet.</p> : (
                <ol className="an-rank">
                  {d.topPosters.map((p) => (
                    <li key={p.id}><button type="button" className="an-link" onClick={() => onOpenUser(p.id)}>{p.displayName}</button><span className="an-rank-n">{nf(p.count)}</span></li>
                  ))}
                </ol>
              )}
            </Section>
            <Section title={`Members (${d.members.length}${d.conversation.memberCount > d.members.length ? ` of ${d.conversation.memberCount}` : ''})`}>
              <div className="an-table-wrap an-scroll">
                <table className="admin-table an-table">
                  <thead><tr><th>Member</th><th>Role</th><th>Joined</th><th className="num">Messages</th><th className="num">Flags</th></tr></thead>
                  <tbody>
                    {d.members.map((m) => (
                      <tr key={m.id}>
                        <td><button type="button" className="an-link" onClick={() => onOpenUser(m.id)}>{m.displayName}</button>{m.banned && <span className="an-open"> banned</span>}</td>
                        <td>{m.role}</td><td className="nowrap">{fmtDateTime(m.joinedAt)}</td><td className="num">{nf(m.messages)}</td><td className="num">{m.flags}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          </div>
          <Section title="Flag history" note="Latest 50. Excerpts are the flag-time snapshot, cut to 140 characters.">
            <FlagList flags={d.flags} showAuthor onOpenUser={onOpenUser} />
          </Section>
        </>
      )}
    </div>
  )
}

export function ConversationsView({ convId, onSelect, onOpenUser }: { convId: number | null; onSelect: (id: number | null) => void; onOpenUser: (id: number) => void }) {
  return convId == null
    ? <ConversationList onOpen={onSelect} />
    : <ConversationDetailView key={convId} id={convId} onBack={() => onSelect(null)} onOpenUser={onOpenUser} />
}
