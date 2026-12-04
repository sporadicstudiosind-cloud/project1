import { useEffect, useState } from 'react'
import { convAvatar, convTitle, previewParts, sortConversations } from '../../conv'
import { actions } from '../../actions'
import { useAppState } from '../../hooks'
import type { Conversation, Me } from '../../types'
import { Avatar, Icon, type IconName } from '../../ds'

/** "5m", "3h", "2d", else a short date. */
function ago(ts: number | undefined, now: number): string {
  if (!ts) return ''
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 45) return 'now'
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function greeting(h: number): string {
  const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)]
  if (h < 5) return pick(['Up late', 'Night owl mode', 'Still awake'])
  if (h < 12) return pick(['Good morning', 'Rise and shine', 'Morning'])
  if (h < 18) return pick(['Good afternoon', 'Hey hey', 'Afternoon'])
  return pick(['Good evening', 'Evening', 'Hey there'])
}
const CAUGHT_UP = ["You're all caught up. Go say something silly.", 'Inbox zero. Legendary. 🏆', 'Nothing new. Suspiciously quiet… 👀', 'All read! Time to start some chaos ✨']

function FeedCard({ conv, me, now, i }: { conv: Conversation; me: Me; now: number; i: number }) {
  const av = convAvatar(conv, me.id)
  const p = previewParts(conv, me.id)
  const other = conv.type === 'dm' ? conv.members.find((m) => m.id !== me.id) : undefined
  const mention = !!conv.lastMessage?.mentions?.includes(me.id) && conv.unreadCount > 0
  return (
    <button type="button" className="nx-feed-card" data-unread={conv.unreadCount > 0 ? '' : undefined} data-testid="home-feed-item"
      style={{ ['--i' as string]: i, ['--card-c' as string]: av.color }}
      onClick={() => void actions.openConversation(conv.id)}>
      <Avatar size="lg" name={av.name} src={av.url ?? undefined} color={av.color}
        status={other ? (other.online ? 'online' : undefined) : undefined}
        effect={(other as { pfpEffect?: string } | undefined)?.pfpEffect} />
      <span className="nx-feed-body">
        <span className="nx-feed-top">
          <strong className="nx-feed-title">{convTitle(conv, me.id)}</strong>
          {mention && <span className="nx-feed-tag">@you</span>}
          <span className="nx-feed-time">{ago(conv.lastMessage?.createdAt ?? conv.updatedAt, now)}</span>
        </span>
        <span className="nx-feed-preview">{p.who && <b>{p.who}: </b>}{p.text}</span>
      </span>
      {conv.unreadCount > 0 && <span className="nx-feed-count" aria-label={`${conv.unreadCount} unread`}>{conv.unreadCount > 99 ? '99+' : conv.unreadCount}</span>}
    </button>
  )
}

/** Home: what's new across every chat, plus quick starts. Replaces 1.4's static welcome panel in 1.5. */
export function HomeFeed({ me, onDialog }: { me: Me; onDialog: (kind: 'newDm' | 'newGroup' | 'discover' | 'search') => void }) {
  const state = useAppState()
  const [now, setNow] = useState(() => Date.now())
  const [hello] = useState(() => greeting(new Date().getHours()))
  const [caughtUp] = useState(() => CAUGHT_UP[Math.floor(Math.random() * CAUGHT_UP.length)])
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t) }, [])
  const all = sortConversations(Object.values(state.conversations))
  const unread = all.filter((c) => c.unreadCount > 0 && !c.muted)
  const recent = all.filter((c) => !unread.includes(c) && c.lastMessage).slice(0, 14)
  const total = unread.reduce((n, c) => n + c.unreadCount, 0)
  const first = (me.displayName || me.username).split(' ')[0]
  const quick: { kind: 'newDm' | 'newGroup' | 'discover' | 'search'; icon: IconName; label: string }[] = [
    { kind: 'newDm', icon: 'chat', label: 'New chat' },
    { kind: 'newGroup', icon: 'users', label: 'New group' },
    { kind: 'discover', icon: 'sparkle', label: 'Discover' },
    { kind: 'search', icon: 'search', label: 'Search' },
  ]
  return (
    <div className="nx-home" data-testid="home-feed">
      <header className="nx-home-hero">
        <h1><span className="nx-home-wave" aria-hidden="true">👋</span> {hello}, {first}!</h1>
        <p>{total ? <>You've got <b>{total}</b> new message{total === 1 ? '' : 's'} in <b>{unread.length}</b> chat{unread.length === 1 ? '' : 's'}.</> : caughtUp}</p>
        <div className="nx-home-quick">
          {quick.map((q) => (
            <button key={q.kind} type="button" className="nx-home-chip" data-testid={`home-${q.kind}`} onClick={() => onDialog(q.kind)}>
              <Icon name={q.icon} size={18} /> {q.label}
            </button>
          ))}
        </div>
      </header>
      {unread.length > 0 && (
        <section className="nx-home-sec">
          <h2>New for you <span className="nx-home-pill">{unread.length}</span></h2>
          <div className="nx-feed">{unread.map((c, i) => <FeedCard key={c.id} conv={c} me={me} now={now} i={i} />)}</div>
        </section>
      )}
      <section className="nx-home-sec">
        <h2>Recent</h2>
        {recent.length ? (
          <div className="nx-feed">{recent.map((c, i) => <FeedCard key={c.id} conv={c} me={me} now={now} i={i + unread.length} />)}</div>
        ) : (
          <div className="nx-home-empty">No chats yet. Start one above ✨</div>
        )}
      </section>
    </div>
  )
}
