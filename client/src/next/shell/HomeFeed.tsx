import { useEffect, useState, type ReactNode } from 'react'
import { convAvatar, convTitle, previewParts, sortConversations } from '../../conv'
import { actions } from '../../actions'
import { useAppState } from '../../hooks'
import type { Conversation, Me } from '../../types'
import { Avatar, Icon, type IconName } from '../../ds'
import { api } from '../../api'
import { can } from '../../components/admin/access'
import { hasConsoleSections } from '../../components/admin/AdminConsole'
import { MegaphoneGlyph } from './icons'
import { InviteCard } from './InviteSheet'
import { FindCard } from './ItemsTab'
import { HomeShop, OnlineNow } from './HomeShop'
import { useServerMeta } from '../../components/shell/meta'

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

/** What a Home widget does; NextApp wires each to the right dialog / sheet. */
export type HomeAction =
  | { kind: 'newDm' | 'newGroup' | 'discover' | 'invite' | 'search' | 'saved' | 'announcements' | 'notifs' }
  | { kind: 'settings'; tab?: 'profile' | 'appearance' | 'notifications' | 'privacy' | 'account' }
  | { kind: 'admin'; tab?: string }

interface WidgetDef { id: string; label: string; icon: IconName | 'megaphone'; staff?: boolean; show?: (me: Me) => boolean; action: HomeAction }
const WIDGETS: WidgetDef[] = [
  { id: 'newDm', label: 'New chat', icon: 'chat', action: { kind: 'newDm' } },
  { id: 'newGroup', label: 'New group', icon: 'users', action: { kind: 'newGroup' } },
  { id: 'discover', label: 'Discover', icon: 'sparkle', action: { kind: 'discover' } },
  { id: 'invite', label: 'Credits', icon: 'crown', action: { kind: 'invite' } },
  { id: 'search', label: 'Search', icon: 'search', action: { kind: 'search' } },
  { id: 'saved', label: 'Saved', icon: 'star', action: { kind: 'saved' } },
  { id: 'news', label: 'News', icon: 'megaphone', action: { kind: 'announcements' } },
  { id: 'notifs', label: 'Notifications', icon: 'bell', action: { kind: 'notifs' } },
  { id: 'themes', label: 'Themes', icon: 'palette', action: { kind: 'settings', tab: 'appearance' } },
  { id: 'profile', label: 'My profile', icon: 'user', action: { kind: 'settings', tab: 'profile' } },
  { id: 'settings', label: 'Settings', icon: 'settings', action: { kind: 'settings' } },
  // Staff widgets: only offered to people who can use them.
  { id: 'admin', label: 'Admin', icon: 'shield', staff: true, show: (m) => hasConsoleSections(m), action: { kind: 'admin' } },
  { id: 'reports', label: 'Reports', icon: 'flag', staff: true, show: (m) => can(m, 'review_flags'), action: { kind: 'admin', tab: 'moderation' } },
  { id: 'people', label: 'People', icon: 'users', staff: true, show: (m) => can(m, 'view_users'), action: { kind: 'admin', tab: 'users' } },
  { id: 'chats', label: 'All chats', icon: 'eye', staff: true, show: (m) => can(m, 'view_conversations'), action: { kind: 'admin', tab: 'conversations' } },
  { id: 'site', label: 'Site controls', icon: 'settings', staff: true, show: (m) => can(m, 'manage_settings'), action: { kind: 'admin', tab: 'site' } },
  { id: 'usage', label: 'DB usage', icon: 'clock', staff: true, show: (m) => can(m, 'view_system'), action: { kind: 'admin', tab: 'system' } },
]
const USER_DEFAULT = ['newDm', 'newGroup', 'invite', 'discover', 'search']
const STAFF_DEFAULT = ['admin', 'reports', 'newDm', 'invite', 'search']

/** Home: what's new across every chat, plus customizable quick widgets. Replaces 1.4's static welcome panel in 1.5. */
export function HomeFeed({ me, onAction, flagCount = 0 }: { me: Me; onAction: (a: HomeAction) => void; flagCount?: number }) {
  const state = useAppState()
  const [now, setNow] = useState(() => Date.now())
  const [hello] = useState(() => greeting(new Date().getHours()))
  const [caughtUp] = useState(() => CAUGHT_UP[Math.floor(Math.random() * CAUGHT_UP.length)])
  const [editing, setEditing] = useState(false)
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t) }, [])
  const all = sortConversations(Object.values(state.conversations))
  const unread = all.filter((c) => c.unreadCount > 0 && !c.muted)
  const recent = all.filter((c) => !unread.includes(c) && c.lastMessage).slice(0, 14)
  const total = unread.reduce((n, c) => n + c.unreadCount, 0)
  const first = (me.displayName || me.username).split(' ')[0]

  const available = WIDGETS.filter((w) => !w.show || w.show(me))
  const staffy = available.some((w) => w.staff)
  const saved = me.prefs?.homeWidgets
  const chosenIds = (saved ?? (staffy ? STAFF_DEFAULT : USER_DEFAULT)).filter((id) => available.some((w) => w.id === id))
  const [draft, setDraft] = useState<string[] | null>(null)
  const ids = draft ?? chosenIds
  const toggle = (id: string) => setDraft((d) => { const cur = d ?? chosenIds; return cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] })
  const finish = () => {
    setEditing(false)
    if (draft) api.updateMe({ prefs: { homeWidgets: draft } }).then(({ user }) => { actions.applyUser(user); setDraft(null) }, () => undefined)
  }
  const glyph = (w: WidgetDef): ReactNode => (w.icon === 'megaphone' ? <MegaphoneGlyph size={18} /> : <Icon name={w.icon} size={18} />)
  const badge = (w: WidgetDef) => (w.id === 'reports' && flagCount > 0 ? <span className="nx-home-chip-badge">{flagCount > 99 ? '99+' : flagCount}</span> : null)

  // The admin-set welcome text (Site & look), shown under the greeting as in 1.4's welcome panel.
  const welcome = (useServerMeta().welcomeMessage ?? '').trim()
  return (
    <div className="nx-home" data-testid="home-feed">
      <header className="nx-home-hero">
        <h1><span className="nx-home-wave" aria-hidden="true">👋</span> {hello}, {first}!</h1>
        <p>{total ? <>You've got <b>{total}</b> new message{total === 1 ? '' : 's'} in <b>{unread.length}</b> chat{unread.length === 1 ? '' : 's'}.</> : caughtUp}</p>
        {welcome && <p className="nx-home-welcome" data-testid="welcome-message">{welcome}</p>}
        <div className="nx-home-quick" data-testid="home-widgets">
          {ids.map((id) => available.find((w) => w.id === id)).filter((w): w is WidgetDef => !!w).map((w) => (
            <button key={w.id} type="button" className={`nx-home-chip${w.staff ? ' is-staff' : ''}`} data-testid={`home-${w.id}`} onClick={() => onAction(w.action)}>
              {glyph(w)} {w.label}{badge(w)}
            </button>
          ))}
          <button type="button" className="nx-home-chip nx-home-chip--edit" data-testid="home-customize" aria-pressed={editing} onClick={() => (editing ? finish() : setEditing(true))}>
            <Icon name={editing ? 'check' : 'edit'} size={16} /> {editing ? 'Done' : 'Customize'}
          </button>
        </div>
        {editing && (
          <div className="nx-home-picker" data-testid="home-widget-picker">
            <p>Tap to add or remove. Your picks follow your account.</p>
            {[false, true].map((staff) => {
              const list = available.filter((w) => !!w.staff === staff)
              if (!list.length) return null
              return (
                <div key={String(staff)} className="nx-home-picker-group">
                  <span className="nx-home-picker-h">{staff ? 'Staff' : 'Everyone'}</span>
                  <div className="nx-home-quick">
                    {list.map((w) => (
                      <button key={w.id} type="button" className={`nx-home-chip nx-home-opt${ids.includes(w.id) ? ' is-on' : ''}`} aria-pressed={ids.includes(w.id)} data-testid={`home-opt-${w.id}`} onClick={() => toggle(w.id)}>
                        {glyph(w)} {w.label}{ids.includes(w.id) && <Icon name="check" size={14} />}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
            <button type="button" className="nx-home-reset" onClick={() => setDraft(staffy ? STAFF_DEFAULT : USER_DEFAULT)}>Back to default</button>
          </div>
        )}
      </header>
      <InviteCard onOpen={() => onAction({ kind: 'invite' })} />
      <FindCard />
      {unread.length > 0 && (
        <section className="nx-home-sec">
          <h2>New for you <span className="nx-home-pill">{unread.length}</span></h2>
          <div className="nx-feed">{unread.map((c, i) => <FeedCard key={c.id} conv={c} me={me} now={now} i={i} />)}</div>
        </section>
      )}
      <OnlineNow list={all} meId={me.id} />
      <HomeShop me={me} />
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
