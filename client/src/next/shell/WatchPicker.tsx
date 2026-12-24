import { useEffect, useRef, useState } from 'react'
import { errorMessage, req } from '../../api'
import { Dialog, Icon, Tabs } from '../../ds'
import { useAppState } from '../../hooks'
import { requestSpectate } from '../../spectate'

interface Row { id: number; type: 'dm' | 'group'; name: string | null; isGlobal: boolean; memberCount: number; messageCount: number; lastMessageAt: number | null; members: { id: number; username: string; displayName: string }[] }
interface Page { conversations: Row[]; total: number; canSpectate?: boolean }

export const WATCH_EVENT = 'sillychat:watch-picker'
/** Opens the picker from anywhere (sidebar menu, Home, a profile, the keyboard). `member` starts on one person's chats. */
export const openWatchPicker = (member?: { id: number; username: string; name: string }) => { window.dispatchEvent(new CustomEvent(WATCH_EVENT, { detail: member ?? null })) }

const when = (t: number | null) => {
  if (!t) return 'No messages'
  const m = Math.round((Date.now() - t) / 60_000)
  return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Staff: find any DM or group and open it read-only. The server checks the permission and logs every chat opened. */
export function WatchPicker({ member, onClose }: { member: { id: number; username: string; name: string } | null; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [type, setType] = useState('all')
  const [who, setWho] = useState(member)
  const [data, setData] = useState<Page | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const mine = useAppState().conversations
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    let on = true
    const t = window.setTimeout(() => {
      const sp = new URLSearchParams({ type, sort: 'activity' })
      if (q.trim()) sp.set('q', q.trim())
      if (who) sp.set('member', String(who.id))
      req<Page>('GET', `/admin/conversations/browse?${sp}`).then((d) => { if (on) { setData(d); setErr(null) } }, (e) => { if (on) setErr(errorMessage(e)) })
    }, q ? 260 : 0)
    return () => { on = false; window.clearTimeout(t) }
  }, [q, type, who])
  const rows = (data?.conversations ?? []).filter((c) => !c.isGlobal)
  const title = (c: Row) => c.name || c.members.map((m) => m.displayName).join(c.type === 'dm' ? ' and ' : ', ') || 'Empty chat'
  const open = (c: Row) => { onClose(); requestSpectate({ conversationId: c.id }) }
  return (
    <Dialog open onClose={onClose} title={who ? `${who.name}'s chats` : 'Watch a chat'}>
      <div className="nx-watch" data-testid="watch-picker" onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        const b = [...(list.current?.querySelectorAll('button') ?? [])]
        const i = b.indexOf(document.activeElement as HTMLButtonElement)
        const to = b[e.key === 'ArrowDown' ? i + 1 : i - 1]
        if (to) { e.preventDefault(); to.focus() }
      }}>
        <div className="nx-watch-find">
          <Icon name="search" size={16} />
          <input type="search" autoFocus placeholder="Person or group name" aria-label="Find any chat" data-testid="watch-search" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && rows[0]) open(rows[0]) }} />
        </div>
        <Tabs aria-label="Kind of chat" value={type} onChange={setType} tabs={[{ id: 'all', label: 'All' }, { id: 'dm', label: 'DMs' }, { id: 'group', label: 'Groups' }]} />
        {who && <button type="button" className="nx-link" onClick={() => setWho(null)}>Show everyone's chats</button>}
        {err && <p className="nx-error" role="alert">{err}</p>}
        {data?.canSpectate === false && <p className="nx-error" role="alert">Watching chats is turned off for your role.</p>}
        <ul ref={list} className="nx-watch-list" aria-label="Chats">
          {rows.map((c) => (
            <li key={c.id}>
              <button type="button" data-testid={`watch-${c.id}`} disabled={data?.canSpectate === false} onClick={() => open(c)}>
                <Icon name={c.type === 'dm' ? 'chat' : 'users'} size={18} />
                <span><strong>{title(c)}</strong><small>{c.type === 'dm' ? 'DM' : `${c.memberCount} people`}, {c.messageCount.toLocaleString()} {c.messageCount === 1 ? 'message' : 'messages'}{mine[c.id] ? ', you are in it' : ''}</small></span>
                <time>{when(c.lastMessageAt)}</time>
              </button>
            </li>
          ))}
        </ul>
        {data && !rows.length && !err && <p className="nx-muted-text">No chats match.</p>}
        <p className="nx-muted-text nx-watch-note">It opens read-only and nobody is told. Every chat you open goes in the staff log. <span className="nx-watch-keys">Shortcut: Ctrl+Shift+E.</span></p>
      </div>
    </Dialog>
  )
}
