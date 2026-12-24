import { useEffect, useId, useState } from 'react'
import { fmtDate, fmtDateTime, Pager, relativeTime, StatusChip, useLoader } from '../shared'
import { nf } from '../analytics/charts'
import {
  convApi, convTitle, DEFAULT_FILTERS, KIND_LABEL,
  type ConvActiveFilter, type ConvFilters, type ConvKind, type ConvModeratedFilter, type ConvRow, type ConvSort, type ConvTypeFilter,
} from './api'

const TYPE_OPTIONS: { value: ConvTypeFilter; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'dm', label: 'Direct messages' },
  { value: 'group', label: 'Groups' },
  { value: 'global', label: '#general and Suggestions' },
]
const ACTIVE_OPTIONS: { value: ConvActiveFilter; label: string }[] = [
  { value: 'any', label: 'Any time' },
  { value: '24h', label: 'Active in the last 24 hours' },
  { value: '7d', label: 'Active in the last 7 days' },
  { value: '30d', label: 'Active in the last 30 days' },
  { value: 'inactive', label: 'Inactive for 30+ days' },
]
const MODERATED_OPTIONS: { value: ConvModeratedFilter; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'hidden', label: 'Has hidden messages' },
  { value: 'deleted', label: 'Has deleted messages' },
  { value: 'either', label: 'Has hidden or deleted' },
]
const SORT_OPTIONS: { value: ConvSort; label: string }[] = [
  { value: 'activity', label: 'Last activity' },
  { value: 'messages', label: 'Messages' },
  { value: 'members', label: 'Members' },
  { value: 'flags', label: 'Open flags' },
  { value: 'created', label: 'Created' },
]

export function KindBadge({ kind }: { kind: ConvKind }) {
  return <span className={`cv-kind cv-kind-${kind}`}>{KIND_LABEL[kind]}</span>
}

/** Debounced text field bound to one filter key. */
function useDraft(value: string, commit: (v: string) => void, ms = 300) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  useEffect(() => {
    if (draft.trim() === value) return
    const t = window.setTimeout(() => commit(draft.trim()), ms)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])
  return [draft, setDraft] as const
}

export function ConversationList({ filters, onFilters, onOpen, onSpectate }: {
  filters: ConvFilters
  onFilters: (f: ConvFilters) => void
  onOpen: (id: number) => void
  /** ---- spectate ---- watch a conversation live; the action is shown only when the server says it is allowed */
  onSpectate?: (id: number) => void
}) {
  const set = (patch: Partial<ConvFilters>) => onFilters({ ...filters, page: 1, ...patch })
  const [q, setQ] = useDraft(filters.q, (v) => set({ q: v }))
  const [createdBy, setCreatedBy] = useDraft(filters.createdBy, (v) => set({ createdBy: v }), 500)
  const [member, setMember] = useDraft(filters.member, (v) => set({ member: v }), 500)
  const list = useLoader(() => convApi.list(filters), [JSON.stringify(filters)])
  const ids = useId()
  const data = list.data
  const dirty = JSON.stringify({ ...filters, page: 1 }) !== JSON.stringify(DEFAULT_FILTERS)
  const spectate = data?.canSpectate && onSpectate ? onSpectate : undefined

  /** Column header that sorts: first click sorts descending, the next flips the direction. */
  const sortTh = (col: ConvSort, label: string, className?: string) => {
    const active = filters.sort === col
    return (
      <th key={col} className={className} aria-sort={active ? (filters.dir === 'asc' ? 'ascending' : 'descending') : 'none'} scope="col">
        <button
          type="button"
          className={`cv-sort${active ? ' is-active' : ''}`}
          onClick={() => set({ sort: col, dir: active && filters.dir === 'desc' ? 'asc' : 'desc' })}
        >
          {label}
          <span aria-hidden="true" className="cv-sort-arrow">{active ? (filters.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
        </button>
      </th>
    )
  }

  return (
    <div className="cv" data-testid="admin-conversations">
      <div className="admin-panel cv-filters" role="search" aria-label="Filter conversations">
        <div className="cv-filter-row">
          <input
            className="input cv-search"
            type="search"
            placeholder="Search by name or member"
            aria-label="Search conversations"
            data-testid="admin-conversation-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <label className="an-field" htmlFor={`${ids}-sort`}>Sort by
            <span className="cv-sort-pair">
              <select id={`${ids}-sort`} className="input" value={filters.sort} data-testid="admin-conversation-sort" onChange={(e) => set({ sort: e.target.value as ConvSort })}>
                {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <button
                type="button"
                className="btn small"
                aria-label={filters.dir === 'desc' ? 'Sorted high to low. Switch to low to high' : 'Sorted low to high. Switch to high to low'}
                onClick={() => set({ dir: filters.dir === 'desc' ? 'asc' : 'desc' })}
              >
                {filters.dir === 'desc' ? 'High → low' : 'Low → high'}
              </button>
            </span>
          </label>
        </div>
        <div className="cv-filter-grid">
          <label className="an-field">Type
            <select className="input" value={filters.type} data-testid="admin-conversation-type" onChange={(e) => set({ type: e.target.value as ConvTypeFilter })}>
              {TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="an-field">Activity
            <select className="input" value={filters.active} data-testid="admin-conversation-active" onChange={(e) => set({ active: e.target.value as ConvActiveFilter })}>
              {ACTIVE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="an-field">Moderated messages
            <select className="input" value={filters.moderated} onChange={(e) => set({ moderated: e.target.value as ConvModeratedFilter })}>
              {MODERATED_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="an-field">Created by
            <input className="input" type="text" placeholder="Username" autoComplete="off" spellCheck={false} value={createdBy} onChange={(e) => setCreatedBy(e.target.value)} />
          </label>
          <label className="an-field">Member
            <input className="input" type="text" placeholder="Username" autoComplete="off" spellCheck={false} data-testid="admin-conversation-member" value={member} onChange={(e) => setMember(e.target.value)} />
          </label>
          <label className="cv-check">
            <input type="checkbox" checked={filters.flags === 'open'} data-testid="admin-conversation-open-flags" onChange={(e) => set({ flags: e.target.checked ? 'open' : 'any' })} />
            Has open flags
          </label>
        </div>
        <div className="cv-filter-foot">
          <span className="muted-text" role="status" aria-live="polite">
            {data ? `${nf(data.total)} conversation${data.total === 1 ? '' : 's'}` : list.loading ? 'Loading…' : ''}
            {data?.filters.member && <> · with <strong>{data.filters.member.displayName}</strong> (@{data.filters.member.username})</>}
            {data?.filters.createdBy && <> · created by <strong>{data.filters.createdBy.displayName}</strong></>}
          </span>
          {dirty && (
            <button type="button" className="btn small ghost" onClick={() => onFilters(DEFAULT_FILTERS)}>
              Reset filters
            </button>
          )}
        </div>
        {data?.unresolved.length ? (
          <div className="form-error" role="alert">
            No account matches the {data.unresolved.map((k) => (k === 'member' ? 'member' : 'creator')).join(' or ')} you typed. Use a username, @username or #id.
          </div>
        ) : null}
      </div>

      {list.error && <div className="form-error" role="alert">{list.error}</div>}
      <div className="table-wrap cv-table-wrap">
        <table className="admin-table cv-table" aria-busy={list.loading}>
          <caption className="sr-only">Conversations. Column buttons change the sort order.</caption>
          <thead>
            <tr>
              <th scope="col">Conversation</th>
              <th scope="col">Type</th>
              {sortTh('members', 'Members', 'num hide-sm')}
              {sortTh('messages', 'Messages', 'num')}
              {sortTh('activity', 'Last activity')}
              {sortTh('flags', 'Open flags', 'num')}
              {sortTh('created', 'Created', 'hide-sm')}
              <th scope="col" className="hide-sm">Created by</th>
              {spectate && <th scope="col"><span className="sr-only">Live</span></th>}
            </tr>
          </thead>
          <tbody>
            {(data?.conversations ?? []).map((c) => <Row key={c.id} c={c} onOpen={onOpen} onSpectate={spectate} />)}
          </tbody>
        </table>
        {!list.loading && data && data.conversations.length === 0 && !list.error && (
          <p className="muted-text table-empty">No conversations match these filters.</p>
        )}
      </div>
      <Pager page={filters.page} total={data?.total ?? 0} pageSize={data?.pageSize ?? 25} onPage={(p) => onFilters({ ...filters, page: p })} />
    </div>
  )
}

function Row({ c, onOpen, onSpectate }: { c: ConvRow; onOpen: (id: number) => void; onSpectate?: (id: number) => void }) {
  const title = convTitle(c)
  const participants = c.isGlobal ? (c.kind === 'court' ? 'Owner and admins' : c.kind === 'mods' ? 'Owner, admins and mods' : 'Everyone') : c.members.map((m) => `@${m.username}`).join(', ') + (c.memberCount > c.members.length ? ` +${c.memberCount - c.members.length}` : '')
  return (
    <tr className="admin-user-row cv-row" onClick={() => onOpen(c.id)}>
      <td className="cv-name-cell">
        <button
          type="button"
          className="cv-name"
          data-testid="admin-conversation-row"
          onClick={(e) => {
            e.stopPropagation()
            onOpen(c.id)
          }}
        >
          <span className="cv-title">{title}</span>
          <span className="cv-sub muted-text">{participants || 'No members'}</span>
        </button>
      </td>
      <td><KindBadge kind={c.kind} /></td>
      <td className="num hide-sm">{nf(c.memberCount)}</td>
      <td className="num">{nf(c.messageCount)}</td>
      <td className="nowrap" title={fmtDateTime(c.lastMessageAt)}>{c.lastMessageAt ? relativeTime(c.lastMessageAt) : <span className="muted-text">No messages</span>}</td>
      <td className="num">
        {c.openFlags > 0 ? (
          <StatusChip tone="warning" title={`${c.openFlags} open of ${c.flags} total`}>
            <span aria-hidden="true">⚑ </span>{c.openFlags} open
          </StatusChip>
        ) : (
          <span className="muted-text" title={`${c.flags} total`}>0</span>
        )}
      </td>
      <td className="nowrap hide-sm" title={fmtDateTime(c.createdAt)}>{fmtDate(c.createdAt)}</td>
      <td className="hide-sm">{c.createdBy ? (c.createdBy.displayName ?? c.createdBy.username) : <span className="muted-text">{c.isGlobal ? 'System' : 'Deleted account'}</span>}</td>
      {onSpectate && (
        <td className="nowrap">
          {/* Global channels hold everyone, the viewer included: they open those normally. */}
          {!c.isGlobal && (
            <button
              type="button"
              className="btn small ghost cv-spectate"
              data-testid="admin-conversation-row-spectate"
              aria-label={`Spectate ${title} live`}
              onClick={(e) => {
                e.stopPropagation()
                onSpectate(c.id)
              }}
            >
              <span className="cv-live-dot" aria-hidden="true" /> Spectate
            </button>
          )}
        </td>
      )}
    </tr>
  )
}
