import { useEffect, useState } from 'react'
import { adminApi } from '../../../adminApi'
import { req } from '../../../api'
import { RoleBadge } from '../../RoleBadge'
import { StatusChip, useLoader, fmtDateTime } from '../shared'
import { BarChart, daysToBars, HeatmapChart, nf, Tile } from './charts'
import { ago, FlagList, Loading, Section, when } from './parts'
import { analyticsApi, type UserAnalytics } from './types'

const ACTION_LABEL: Record<string, string> = {
  'user.ban': 'Banned', 'user.unban': 'Unbanned', 'user.suspend': 'Suspended', 'user.unsuspend': 'Suspension lifted', 'user.role': 'Role changed',
  'user.edit': 'Profile edited', 'user.reset_strikes': 'Strikes reset', 'user.theme_grant': 'Theme access', 'user.warning': 'Warning sent',
  'user.reset_password': 'Password reset', 'user.logout_all': 'Signed out everywhere',
}

function PeoplePicker({ onPick }: { onPick: (id: number) => void }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(input.trim()), 250); return () => clearTimeout(t) }, [input])
  const { data, error } = useLoader(() => adminApi.users(q, 'all', 1), [q])
  return (
    <div className="an-view" data-testid="analytics-people">
      <input className="input an-search" type="search" placeholder="Find a person by name or @username" aria-label="Find a person" value={input} onChange={(e) => setInput(e.target.value)} autoFocus />
      <p className="an-note">Pick an account to see its full activity, moderation history and account history. Counts only: no message text.</p>
      {!data ? <Loading error={error} /> : (
        <div className="an-table-wrap">
          <table className="admin-table an-table">
            <thead><tr><th>Person</th><th>Role</th><th className="num">Messages</th><th>Last seen</th></tr></thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td><button type="button" className="an-link" onClick={() => onPick(u.id)}>{u.displayName}</button> <span className="an-dim">@{u.username}</span>{u.bannedAt ? <span className="an-open"> banned</span> : null}</td>
                  <td><RoleBadge role={u.role} /></td>
                  <td className="num">{nf(u.messageCount)}</td>
                  <td className="nowrap">{when(u.lastSeen)}</td>
                </tr>
              ))}
              {data.users.length === 0 && <tr><td colSpan={4} className="an-empty">No people match.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function UserPage({ id, onBack, onOpenConversation, onOpenUser }: { id: number; onBack: () => void; onOpenConversation: (id: number) => void; onOpenUser: (id: number) => void }) {
  const { data: a, error } = useLoader(() => req<UserAnalytics>('GET', analyticsApi.user(id)), [id])
  return (
    <div className="an-view" data-testid="analytics-user">
      <button type="button" className="btn small ghost an-back" onClick={onBack}>← All people</button>
      {!a ? <Loading error={error} /> : (
        <>
          <header className="an-head">
            <h3 className="an-title">{a.user.displayName}</h3>
            <span className="an-dim">@{a.user.username}</span>
            <RoleBadge role={a.user.role} />
            <StatusChip tone={a.user.status === 'banned' ? 'danger' : a.user.status === 'suspended' ? 'warning' : 'success'}>
              {a.user.status === 'suspended' && a.user.suspendedUntil ? `Suspended until ${fmtDateTime(a.user.suspendedUntil)}` : a.user.status === 'banned' ? 'Banned' : 'Active'}
            </StatusChip>
            <StatusChip tone={a.user.strikes > 0 ? 'warning' : 'neutral'}>{a.user.strikes} {a.user.strikes === 1 ? 'strike' : 'strikes'}</StatusChip>
          </header>
          <p className="an-note">
            Joined {fmtDateTime(a.user.createdAt)} · last seen {when(a.user.lastSeen)} · first message {when(a.messages.firstAt)}
            {a.user.banReason ? ` · ban reason: ${a.user.banReason}` : ''}
          </p>
          <div className="an-tiles">
            <Tile label="Messages" value={a.messages.total} sub={`${nf(a.messages.last7)} this week · ${nf(a.messages.last30)} this month`} />
            <Tile label="Average length" value={`${a.messages.avgLength}`} sub="characters per message" />
            <Tile label="People talked to" value={a.social.people} sub={`${a.social.dms} ${a.social.dms === 1 ? 'DM' : 'DMs'} · ${a.social.groups} ${a.social.groups === 1 ? 'group' : 'groups'} · ${a.social.groupsStarted} started`} />
            <Tile label="Mentions" value={a.mentions.sent} sub={`sent · ${nf(a.mentions.received)} received`} />
            <Tile label="Replies" value={a.replies.sent} sub={`sent · ${nf(a.replies.received)} received`} />
            <Tile label="Reactions" value={a.reactions.received} sub={`received · ${nf(a.reactions.given)} given`} />
            <Tile label="Media" value={a.media.photos + a.media.gifs + a.media.voice} sub={`${a.media.photos} photos · ${a.media.gifs} GIFs · ${a.media.voice} voice`} />
            <Tile label="Edits and deletes" value={a.messages.edits} sub={`edits · ${a.messages.deleted} deleted · ${a.messages.commands} commands`} />
            <Tile label="Flags" value={a.moderation.flags} sub={`${a.moderation.open} open · ${a.moderation.upheld} upheld`} />
            <Tile label="Reports" value={a.reports.against} sub={`against them · ${a.reports.filed} filed`} />
            <Tile label="Blocks" value={a.blocks.received} sub={`received · ${a.blocks.given} given`} />
            <Tile label="Devices" value={a.devices.pushSubscriptions} sub={`push subscriptions · ${a.devices.scheduledPending} scheduled`} />
          </div>
          <div className="an-charts">
            <BarChart title="Messages per day, last 30 days" data={daysToBars(a.daily30)} unit="message" />
            <HeatmapChart title="Activity by weekday and hour" cells={a.heatmap.cells} days={a.heatmap.days} />
          </div>
          <div className="an-two">
            <Section title="Top conversations">
              {a.topConversations.length === 0 ? <p className="an-empty">No messages yet.</p> : (
                <ol className="an-rank">
                  {a.topConversations.map((c) => (
                    <li key={c.id}><button type="button" className="an-link" onClick={() => onOpenConversation(c.id)}>{c.name}</button> <span className="an-dim">{c.isGeneral ? '#general' : c.isSuggestionBox ? 'suggestion box' : c.type === 'dm' ? 'DM' : 'group'}</span><span className="an-rank-n">{nf(c.count)}</span></li>
                  ))}
                </ol>
              )}
            </Section>
            <Section title="Talks with most" note="Messages both of you wrote in shared chats (suggestion box excluded).">
              {a.topPeople.length === 0 ? <p className="an-empty">No shared conversations yet.</p> : (
                <ol className="an-rank">
                  {a.topPeople.map((p) => (
                    <li key={p.id}><button type="button" className="an-link" onClick={() => onOpenUser(p.id)}>{p.displayName}</button> <span className="an-dim">@{p.username}</span><span className="an-rank-n">{nf(p.count)}</span></li>
                  ))}
                </ol>
              )}
            </Section>
          </div>
          <Section title="Flag history" note="Latest 50. Excerpts are the flag-time snapshot, cut to 140 characters.">
            <FlagList flags={a.flags} onOpenConversation={onOpenConversation} />
          </Section>
          <Section title="Account history" note="Staff actions on this account, from the audit log.">
            {a.history.length === 0 ? <p className="an-empty">Nothing recorded.</p> : (
              <div className="an-table-wrap">
                <table className="admin-table an-table">
                  <thead><tr><th>When</th><th>Action</th><th>By</th><th>Details</th></tr></thead>
                  <tbody>
                    {a.history.map((h) => (
                      <tr key={h.id}>
                        <td className="nowrap" title={ago(h.at)}>{fmtDateTime(h.at)}</td>
                        <td>{ACTION_LABEL[h.action] ?? h.action}</td>
                        <td>{h.by?.name ?? 'System'}</td>
                        <td>{[h.detail, h.reason ? `Reason: ${h.reason}` : null].filter(Boolean).join(' · ') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  )
}

export function PeopleView({ userId, onSelect, onOpenConversation }: { userId: number | null; onSelect: (id: number | null) => void; onOpenConversation: (id: number) => void }) {
  return userId == null
    ? <PeoplePicker onPick={onSelect} />
    : <UserPage key={userId} id={userId} onBack={() => onSelect(null)} onOpenConversation={onOpenConversation} onOpenUser={onSelect} />
}
