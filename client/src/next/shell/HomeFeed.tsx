import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { convAvatar, convTitle, previewParts, sortConversations } from '../../conv'
import { actions } from '../../actions'
import { useAppState } from '../../hooks'
import type { Conversation, Me } from '../../types'
import { Avatar, Icon, type IconName } from '../../ds'
import { api, errorMessage } from '../../api'
import { toast } from '../../ui'
import { can, hasConsoleSections } from '../../components/admin/access'
import { MegaphoneGlyph } from './icons'
import { InviteCard } from './InviteSheet'
import { FindCard } from './FindCard'
import { HomeShop, OnlineNow } from './HomeShop'
import { useServerMeta } from '../../components/shell/meta'
import { GeneralTop, Happening, Photos, useHomeData } from './HomeBlocks'
import { ago } from './homeTime'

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
  | { kind: 'watch' }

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
  { id: 'watch', label: 'Watch a chat', icon: 'eye', staff: true, show: (m) => can(m, 'view_conversations') && can(m, 'spectate_conversations'), action: { kind: 'watch' } },
  { id: 'site', label: 'Site controls', icon: 'settings', staff: true, show: (m) => can(m, 'manage_settings'), action: { kind: 'admin', tab: 'site' } },
  { id: 'usage', label: 'DB usage', icon: 'clock', staff: true, show: (m) => can(m, 'view_system'), action: { kind: 'admin', tab: 'system' } },
]
const DEFAULT_WIDGETS = ['newDm', 'newGroup', 'discover', 'themes']

interface Block { id: string; half: boolean; hidden: boolean }
const BLOCKS: Record<string, { title: string; empty: string; half?: boolean }> = {
  new: { title: 'New for you', empty: 'Unread chats show up here.' },
  recent: { title: 'Recent chats', empty: 'Your latest chats show up here.' },
  general: { title: 'Popular in #general', empty: 'Messages people react to in #general show up here.', half: true },
  happening: { title: "What's happening", empty: 'New people, badges and announcements show up here.', half: true },
  photos: { title: 'Photos and GIFs', empty: 'Pictures from your chats show up here.' },
  online: { title: 'Online now', empty: 'People you have a DM with show up here when they are online.' },
  shop: { title: 'In the shop', empty: 'Themes and effects you do not have yet show up here.' },
}
const DEFAULT_BLOCKS: Block[] = Object.entries(BLOCKS).map(([id, b]) => ({ id, half: !!b.half, hidden: false }))
/** Saved layout -> blocks. Unknown ids are dropped, and a block added to the app later joins at the end. */
function readBlocks(saved: string[] | undefined): Block[] {
  if (!saved) return DEFAULT_BLOCKS
  const out = saved.map((x) => ({ id: x.replace(/^-/, '').replace(/:h$/, ''), half: x.endsWith(':h'), hidden: x.startsWith('-') })).filter((b, i, a) => BLOCKS[b.id] && a.findIndex((y) => y.id === b.id) === i)
  return [...out, ...DEFAULT_BLOCKS.filter((b) => !out.some((x) => x.id === b.id))]
}
const writeBlocks = (list: Block[]) => list.map((b) => `${b.hidden ? '-' : ''}${b.id}${b.half ? ':h' : ''}`)

/** Blocks glide to their new place when the order or size changes. */
function useGlide(key: string) {
  const ref = useRef<HTMLDivElement>(null)
  const last = useRef(new Map<string, DOMRect>())
  useLayoutEffect(() => {
    const calm = document.documentElement.dataset.motion === 'lite' || matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, DOMRect>()
    for (const el of ref.current?.querySelectorAll<HTMLElement>('[data-block]') ?? []) {
      const id = el.dataset.block!; const r = el.getBoundingClientRect(); const was = last.current.get(id)
      next.set(id, r)
      if (!calm && was && (was.left !== r.left || was.top !== r.top) && key) el.animate([{ transform: `translate(${was.left - r.left}px, ${was.top - r.top}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.9,.3,1)' })
    }
    last.current = next
  }, [key])
  return ref
}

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
  const total = unread.reduce((n, c) => n + c.unreadCount, 0)
  const first = (me.displayName || me.username).split(' ')[0]

  const available = WIDGETS.filter((w) => !w.show || w.show(me))
  const saved = me.prefs?.homeWidgets
  const chosenIds = (saved ?? DEFAULT_WIDGETS).filter((id) => available.some((w) => w.id === id))
  const [draft, setDraft] = useState<string[] | null>(null)
  const ids = draft ?? chosenIds
  const toggle = (id: string) => setDraft((d) => { const cur = d ?? chosenIds; return cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] })
  const [layout, setLayout] = useState<Block[] | null>(null)
  const blocks = layout ?? readBlocks(me.prefs?.homeBlocks)
  const change = (f: (b: Block[]) => Block[]) => setLayout((l) => f(l ?? blocks))
  const patch = (id: string, p: Partial<Block>) => change((l) => l.map((b) => (b.id === id ? { ...b, ...p } : b)))
  const move = (id: string, to: number) => change((l) => {
    const shown = l.filter((b) => !b.hidden); const b = shown.find((x) => x.id === id)
    if (!b || to < 0 || to >= shown.length) return l
    const rest = shown.filter((x) => x.id !== id); rest.splice(to, 0, b)
    return [...rest, ...l.filter((x) => x.hidden)]
  })
  const finish = () => {
    setEditing(false)
    if (!draft && !layout) return
    const prefs = { ...(draft && { homeWidgets: draft }), ...(layout && { homeBlocks: writeBlocks(layout) }) }
    api.updateMe({ prefs }).then(({ user }) => { actions.applyUser(user); setDraft(null); setLayout(null) }, (e) => toast.error(errorMessage(e)))
  }
  const glyph = (w: WidgetDef): ReactNode => (w.icon === 'megaphone' ? <MegaphoneGlyph size={18} /> : <Icon name={w.icon} size={18} />)
  const badge = (w: WidgetDef) => (w.id === 'reports' && flagCount > 0 ? <span className="nx-home-chip-badge">{flagCount > 99 ? '99+' : flagCount}</span> : null)

  // The admin-set welcome text (Site & look), shown under the greeting as in 1.4's welcome panel.
  const welcome = (useServerMeta().welcomeMessage ?? '').trim()
  const shown = blocks.filter((b) => !b.hidden)
  const has = (id: string) => shown.some((b) => b.id === id)
  const data = useHomeData(me.id, ['general', 'happening', 'photos'].filter(has))
  const recent = all.filter((c) => !unread.includes(c) && c.lastMessage).slice(0, 8)
  const cards = (list: Conversation[]) => <div className="nx-feed">{list.map((c, i) => <FeedCard key={c.id} conv={c} me={me} now={now} i={i} />)}</div>
  const online = all.some((c) => c.type === 'dm' && c.members.some((m) => m.id !== me.id && m.online))
  const body: Record<string, ReactNode> = {
    new: unread.length ? cards(unread) : null,
    recent: recent.length ? cards(recent) : null,
    general: data?.general?.items.length ? <GeneralTop data={data.general} /> : null,
    happening: data?.happening?.length ? <Happening list={data.happening} now={now} onNews={() => onAction({ kind: 'announcements' })} /> : null,
    photos: data?.photos?.length ? <Photos list={data.photos} /> : null,
    online: online ? <OnlineNow list={all} meId={me.id} /> : null,
    shop: <HomeShop me={me} plain={editing} />,
  }
  const [drag, setDrag] = useState<string | null>(null)
  const grid = useGlide(blocks.map((b) => b.id + b.half + b.hidden).join())
  const grab = (e: PointerEvent<HTMLButtonElement>, id: string) => {
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId); setDrag(id)
    let at = 0
    const on = (ev: globalThis.PointerEvent) => {
      const over = document.elementsFromPoint(ev.clientX, ev.clientY).find((x) => x.closest('[data-block]'))?.closest<HTMLElement>('[data-block]')
      if (!over || over.dataset.block === id || Date.now() - at < 280) return // one step at a time, so blocks do not flicker back and forth
      at = Date.now()
      const order = [...grid.current!.querySelectorAll<HTMLElement>('[data-block]')].map((x) => x.dataset.block)
      move(id, order.indexOf(over.dataset.block))
    }
    const off = () => { setDrag(null); el.removeEventListener('pointermove', on); el.removeEventListener('pointerup', off); el.removeEventListener('pointercancel', off) }
    el.addEventListener('pointermove', on); el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off)
  }
  const nudge = (e: KeyboardEvent, id: string, i: number) => {
    const by = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0
    if (by) { e.preventDefault(); move(id, i + by) }
  }
  return (
    <div className="nx-home" data-testid="home-feed">
      <header className="nx-home-hero">
        <h1>{hello}, {first}</h1>
        <p>{total ? <><b>{total}</b> new message{total === 1 ? '' : 's'} in <b>{unread.length}</b> chat{unread.length === 1 ? '' : 's'}.</> : caughtUp}</p>
        {welcome && <p className="nx-home-welcome" data-testid="welcome-message">{welcome}</p>}
        <div className="nx-home-quick" data-testid="home-widgets">
          {ids.map((id) => available.find((w) => w.id === id)).filter((w): w is WidgetDef => !!w).map((w) => (
            <button key={w.id} type="button" className={`nx-home-chip${w.staff ? ' is-staff' : ''}`} data-testid={`home-${w.id}`} onClick={() => onAction(w.action)}>
              {glyph(w)} {w.label}{badge(w)}
            </button>
          ))}
          <button type="button" className="nx-home-chip nx-home-chip--edit" data-testid="home-customize" aria-pressed={editing} aria-label={editing ? 'Done' : 'Edit Home'} onClick={() => (editing ? finish() : setEditing(true))}>
            <Icon name={editing ? 'check' : 'edit'} size={16} /> {editing ? 'Done' : 'Edit'}
          </button>
        </div>
        {editing && (
          <div className="nx-home-picker" data-testid="home-widget-picker">
            <p>Pick your shortcuts here. Below, drag blocks to reorder them, change their width or hide them. It follows your account.</p>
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
            {blocks.some((b) => b.hidden) && (
              <div className="nx-home-picker-group">
                <span className="nx-home-picker-h">Hidden blocks</span>
                <div className="nx-home-quick">
                  {blocks.filter((b) => b.hidden).map((b) => <button key={b.id} type="button" className="nx-home-chip nx-home-opt" data-testid={`home-show-${b.id}`} onClick={() => patch(b.id, { hidden: false })}><Icon name="plus" size={16} /> {BLOCKS[b.id].title}</button>)}
                </div>
              </div>
            )}
            <button type="button" className="nx-home-reset" data-testid="home-reset" onClick={() => { setDraft(DEFAULT_WIDGETS); setLayout(DEFAULT_BLOCKS) }}>Back to default</button>
          </div>
        )}
      </header>
      <div className="nx-home-cards">
        <InviteCard onOpen={() => onAction({ kind: 'invite' })} />
        <FindCard />
      </div>
      <div className="nx-home-blocks"><div ref={grid} className="nx-home-grid" data-editing={editing || undefined} data-testid="home-blocks">
        {shown.map((b, i) => {
          const def = BLOCKS[b.id]; const content = body[b.id]
          if (!content && !editing) return null
          return (
            <section key={b.id} className="nx-home-sec nx-block" data-block={b.id} data-half={b.half || undefined} data-dragging={drag === b.id || undefined} data-testid={`home-block-${b.id}`} aria-label={def.title}>
              {editing ? (
                <div className="nx-block-bar">
                  <button type="button" className="nx-block-grip" aria-label={`Move ${def.title}. Drag, or use the arrow keys`} data-testid={`home-move-${b.id}`} onPointerDown={(e) => grab(e, b.id)} onKeyDown={(e) => nudge(e, b.id, i)}><Icon name="menu" size={18} /></button>
                  <h2>{def.title}</h2>
                  <button type="button" className="nx-block-btn nx-block-size" aria-pressed={b.half} data-testid={`home-size-${b.id}`} onClick={() => patch(b.id, { half: !b.half })}>{b.half ? 'Half width' : 'Full width'}</button>
                  <button type="button" className="nx-block-btn" aria-label={`Hide ${def.title}`} data-testid={`home-hide-${b.id}`} onClick={() => patch(b.id, { hidden: true })}><Icon name="close" size={16} /></button>
                </div>
              ) : b.id === 'shop' ? null : <h2>{def.title}{b.id === 'new' && <span className="nx-home-pill">{unread.length}</span>}</h2>}
              <div className="nx-block-body" inert={editing}>{content ?? <p className="nx-home-empty">{def.empty}</p>}</div>
            </section>
          )
        })}
      </div></div>
    </div>
  )
}
