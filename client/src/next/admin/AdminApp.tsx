import { useStaffWaiting } from '../../staffWaiting'
import { useBackLayer } from '../../backstack'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Badge, Button, Dialog, Icon, IconButton, Sheet, ToastProvider, type IconName } from '../../ds'
import { ResizeEdge, useTucked, useWidth } from '../../ds/resize'
import { useMedia } from '../shell/hooks'
import { can } from '../../components/admin/access'
import { ErrorBoundary } from '../../components/ErrorBoundary'
import { queueApi } from '../../components/admin/queue/api'
import { markFlagsSeen, onFlagEvent } from '../../modstate'
import type { Me } from '../../types'
import '../../admin.css'
import './admin.css'
import { Overview } from './pages/Overview'
import { People } from './pages/People'
import { Reports } from './pages/Reports'
import { UserDrawer } from './pages/UserDrawer'
import { AuditPage } from './pages/Audit'
import { DeletedPage } from './pages/Deleted'
import { PowersPage } from './pages/Powers'
import { UsagePage } from './pages/Usage'
import { SitePage } from './pages/Site'
import { Embed } from './pages/Embed'

// Rarely used 1.4 tabs, embedded as they are and reskinned by next/legacy-skin.css.
const SettingsTab = lazy(() => import('../../components/admin/SettingsTab').then((m) => ({ default: m.SettingsTab })))
const RolesTab = lazy(() => import('../../components/admin/RolesTab').then((m) => ({ default: m.RolesTab })))
const CustomRolesTab = lazy(() => import('../../components/admin/CustomRolesTab').then((m) => ({ default: m.CustomRolesTab })))
const ConversationsTab = lazy(() => import('../../components/admin/ConversationsTab').then((m) => ({ default: m.ConversationsTab })))
const AnalyticsTab = lazy(() => import('../../components/admin/analytics/AnalyticsTab').then((m) => ({ default: m.AnalyticsTab })))
const SocialGraphTab = lazy(() => import('../../components/admin/graph/SocialGraphTab').then((m) => ({ default: m.SocialGraphTab })))
const DashboardTab = lazy(() => import('../../components/admin/DashboardTab').then((m) => ({ default: m.DashboardTab })))
const InsightsTab = lazy(() => import('../../components/admin/InsightsTab').then((m) => ({ default: m.InsightsTab })))
const SystemTab = lazy(() => import('../../components/admin/system/SystemTab').then((m) => ({ default: m.SystemTab })))
const InvitesTab = lazy(() => import('../../components/admin/InvitesTab').then((m) => ({ default: m.InvitesTab })))
const BlocklistTab = lazy(() => import('../../components/admin/BlocklistTab').then((m) => ({ default: m.BlocklistTab })))
const SevereFilterAdmin = lazy(() => import('../../components/admin/SevereFilterAdmin').then((m) => ({ default: m.SevereFilterAdmin })))
const ChatLimitAdmin = lazy(() => import('../../components/admin/ChatLimitAdmin').then((m) => ({ default: m.ChatLimitAdmin })))
const SpamFilterAdmin = lazy(() => import('../../components/admin/SpamFilterAdmin').then((m) => ({ default: m.SpamFilterAdmin })))
const KlipyKeyField = lazy(() => import('../../components/admin/KlipyKeyField').then((m) => ({ default: m.KlipyKeyField })))
const AnnouncementsAdmin = lazy(() => import('../../components/announce/AnnouncementsAdmin').then((m) => ({ default: m.AnnouncementsAdmin })))

export type AdminKey =
  | 'powers' | 'dashboard' | 'insights' | 'analytics' | 'graph' | 'users' | 'deleted' | 'moderation' | 'conversations' | 'roles' | 'customRoles'
  | 'site' | 'announce' | 'signups' | 'look' | 'rules' | 'ai' | 'safety' | 'system' | 'audit'

interface Ctx {
  me: Me
  openUser: (id: number) => void
  openChat: (id: number) => void
  go: (key: string) => void
  setDirty: (d: boolean) => void
  focusConversation: number | null
  consumeConversation: () => void
  hasKey: (key: string) => boolean
  openFlags: number | null
}
interface TabDef {
  key: AdminKey
  label: string
  page: string
  hint: string
  visible: (me: Me) => boolean
  render: (c: Ctx) => ReactNode
}
interface PageDef { id: string; label: string; icon: IconName }

const PAGES: PageDef[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'powers', label: 'Your powers', icon: 'crown' },
  { id: 'people', label: 'People & roles', icon: 'users' },
  { id: 'safety', label: 'Safety', icon: 'flag' },
  { id: 'chats', label: 'All chats', icon: 'chat' },
  { id: 'site', label: 'Site & look', icon: 'palette' },
  { id: 'logs', label: 'Logs & usage', icon: 'clock' },
]
const SETTINGS = (page: string) => (c: Ctx) => (
  <Embed><SettingsTab me={c.me} onDirtyChange={c.setDirty} openTab={c.go} hasTab={c.hasKey} page={page} /></Embed>
)
const gap = <div style={{ height: 'var(--ds-space-4)' }} />
const E = (children: ReactNode) => <Embed>{children}</Embed>

// Same permission checks as 1.4's console (components/admin/AdminConsole.tsx), key for key.
const TABS: TabDef[] = [
  { key: 'dashboard', label: 'Dashboard', page: 'home', hint: 'How the site is doing right now', visible: (m) => can(m, 'view_dashboard'), render: (c) => (<><Overview me={c.me} go={c.go} hasKey={c.hasKey} />{gap}{E(<DashboardTab trendsOnly onTab={(t) => c.go(t)} hasTab={c.hasKey} />)}</>) },
  { key: 'insights', label: 'Insights', page: 'home', hint: 'Engagement, retention, moderation load and AI provider health', visible: (m) => can(m, 'view_dashboard'), render: () => E(<InsightsTab />) },
  { key: 'analytics', label: 'Activity charts', page: 'home', hint: 'People, chats and messages over time', visible: (m) => can(m, 'view_analytics'), render: (c) => E(<AnalyticsTab me={c.me} focus={null} onFocusConsumed={() => {}} />) },
  { key: 'graph', label: 'Who talks to whom', page: 'home', hint: 'Counts only; every view is logged', visible: (m) => can(m, 'view_user_graph'), render: (c) => E(<SocialGraphTab me={c.me} onOpenUser={c.hasKey('users') ? c.openUser : undefined} />) },
  { key: 'powers', label: 'Your powers', page: 'powers', hint: 'Only you have these', visible: (m) => m.role === 'owner', render: (c) => <PowersPage openUser={c.openUser} /> },
  { key: 'users', label: 'Find people', page: 'people', hint: 'Search someone, then warn, mute, ban, verify or change their role', visible: (m) => can(m, 'view_users'), render: (c) => <People me={c.me} onOpenUser={c.openUser} /> },
  { key: 'deleted', label: 'Recently deleted', page: 'people', hint: 'Deleted accounts wait 7 days before they are erased. Bring one back here.', visible: (m) => can(m, 'delete_users'), render: (c) => <DeletedPage me={c.me} /> },
  { key: 'roles', label: 'What roles can do', page: 'people', hint: 'Turn powers on or off for each role', visible: (m) => (m.role === 'owner' || m.role === 'admin') && can(m, 'view_users'), render: (c) => E(<RolesTab me={c.me} onDirtyChange={c.setDirty} />) },
  { key: 'customRoles', label: 'Custom roles', page: 'people', hint: 'Badges, colours, extra powers, perks and profile stats', visible: (m) => can(m, 'manage_custom_roles'), render: (c) => E(<CustomRolesTab me={c.me} onDirtyChange={c.setDirty} />) },
  { key: 'safety', label: 'Staff limits', page: 'people', hint: 'Owner only: limits on what staff can do, and edit-history visibility', visible: (m) => m.role === 'owner', render: SETTINGS('safety') },
  { key: 'moderation', label: 'Reports inbox', page: 'safety', hint: 'Reports, flags, hidden messages and name approvals', visible: (m) => can(m, 'review_flags'), render: (c) => <Reports me={c.me} onOpenUser={c.hasKey('users') ? c.openUser : undefined} onOpenChat={c.hasKey('conversations') ? c.openChat : undefined} /> },
  { key: 'rules', label: 'Filters & strikes', page: 'safety', hint: 'Word filters, blocklist, strikes and automatic penalties, @handle changes', visible: (m) => can(m, 'manage_blocklist') || can(m, 'manage_settings'), render: (c) => (<>{SETTINGS('rules')(c)}{can(c.me, 'manage_blocklist') && (<>{gap}{E(<SevereFilterAdmin me={c.me} />)}{gap}{E(<SpamFilterAdmin me={c.me} />)}{gap}{E(<BlocklistTab />)}</>)}</>) },
  { key: 'ai', label: 'AI moderation', page: 'safety', hint: 'Providers, keys, scan mode and image scanning', visible: (m) => can(m, 'manage_ai'), render: SETTINGS('ai') },
  { key: 'conversations', label: 'All conversations', page: 'chats', hint: 'Every DM and group on the site: filter, read a transcript or watch live (every view is logged)', visible: (m) => can(m, 'view_conversations'), render: (c) => (<>{E(<ConversationsTab me={c.me} focusId={c.focusConversation} onFocusConsumed={c.consumeConversation} onOpenUser={c.hasKey('users') ? c.openUser : undefined} />)}{gap}{E(<ChatLimitAdmin me={c.me} />)}</>) },
  { key: 'site', label: 'Emergency switches', page: 'site', hint: 'Lock the site, switch single features off, database budget', visible: (m) => can(m, 'site_control'), render: (c) => <SitePage go={c.go} hasKey={c.hasKey} onDirtyChange={c.setDirty} /> },
  { key: 'announce', label: 'Announcements', page: 'site', hint: 'Posts, the banner at the top and the login notice', visible: (m) => can(m, 'broadcast') || can(m, 'manage_settings'), render: (c) => (<>{can(c.me, 'broadcast') && E(<AnnouncementsAdmin />)}{can(c.me, 'manage_settings') && (<>{gap}{SETTINGS('announce')(c)}</>)}</>) },
  { key: 'signups', label: 'Who can join', page: 'site', hint: 'Sign-up rules and invite codes', visible: (m) => can(m, 'manage_invites'), render: (c) => (<>{SETTINGS('signups')(c)}{gap}{E(<InvitesTab />)}</>) },
  { key: 'look', label: 'Themes & media', page: 'site', hint: 'Site name and colours, themes and grants, custom emoji, GIFs, voice clean-up', visible: (m) => can(m, 'manage_settings') || can(m, 'manage_ai') || can(m, 'delete_messages'), render: (c) => (<>{SETTINGS('look')(c)}{can(c.me, 'manage_ai') && (<>{gap}{E(<KlipyKeyField />)}</>)}</>) },
  { key: 'audit', label: 'Staff action log', page: 'logs', hint: 'Every staff action, filterable, with undo', visible: (m) => can(m, 'view_audit'), render: (c) => <AuditPage me={c.me} /> },
  { key: 'system', label: 'Database usage', page: 'logs', hint: 'Daily database budget, heavy queries, storage and services', visible: (m) => can(m, 'view_system'), render: (c) => <UsagePage me={c.me} embedded={E(<SystemTab me={c.me} />)} /> },
]
const ALIASES: Record<string, AdminKey> = { settings: 'ai', invites: 'signups', blocklist: 'rules', media: 'look', queue: 'moderation', flags: 'moderation' }

/** True when the account can open at least one section (the shell shows the admin entry only then). */
export function hasAdminAccess(me: Me): boolean {
  return TABS.some((t) => t.visible(me))
}

export interface AdminAppProps {
  me: Me
  onClose: () => void
  /** Deep link from a profile card: open the People drawer on this person. */
  initialUserId?: number
  /** Open on this section (e.g. 'users', 'moderation') when the viewer can see it. */
  initialTab?: string
}

export default function AdminApp({ me, onClose, initialUserId, initialTab }: AdminAppProps) {
  const tabs = useMemo(() => TABS.filter((t) => t.visible(me)), [me])
  const keys = tabs.map((t) => t.key).join(',')
  const [tab, setTab] = useState<AdminKey>(() => (tabs.find((t) => t.key === initialTab)?.key ?? tabs[0]?.key ?? 'dashboard'))
  const [drawerUser, setDrawerUser] = useState<number | null>(initialUserId ?? null)
  const [focusConv, setFocusConv] = useState<number | null>(null)
  const waiting = useStaffWaiting()
  const [openFlags, setOpenFlags] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<null | { next: () => void }>(null)
  const dirty = useRef(new Set<AdminKey>()) // parts with unsaved edits (several are open at once)

  useEffect(() => { markFlagsSeen() }, [])
  useEffect(() => { if (!tabs.some((t) => t.key === tab) && tabs[0]) setTab(tabs[0].key) }, [keys, tab, tabs])

  const refreshFlags = useCallback(() => {
    if (!can(me, 'review_flags')) return
    queueApi.count().then((r) => setOpenFlags(r.open)).catch(() => { /* keep the last number */ })
  }, [me])
  useEffect(() => { refreshFlags() }, [refreshFlags, tab])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const off = onFlagEvent(() => { clearTimeout(t); t = setTimeout(refreshFlags, 400) })
    return () => { clearTimeout(t); off() }
  }, [refreshFlags])

  // Leaving the page (reload, tab close) with unsaved admin edits asks first.
  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent) => { if (dirty.current.size) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', onBefore)
    return () => window.removeEventListener('beforeunload', onBefore)
  }, [])
  const guard = useCallback((next: () => void) => { if (dirty.current.size) setConfirm({ next }); else next() }, [])
  // Each page is one long scroll: its parts are stacked, the list and chips jump between them, and the highlighted part
  // follows the scroll position. A part loads its data only when it comes near the screen.
  const mainRef = useRef<HTMLElement>(null)
  const stackRef = useRef<HTMLDivElement>(null)
  // The part that was asked for. It is held in place while the parts around it load and change height, until the person scrolls.
  const pin = useRef<AdminKey | null>(null)
  const pageOf = useCallback((k: AdminKey) => tabs.find((t) => t.key === k)?.page, [tabs])
  const scrollToSec = useCallback((k: AdminKey, smooth = false) => {
    const main = mainRef.current
    if (!main) return
    const first = tabs.find((t) => t.page === pageOf(k))?.key === k
    const el = main.querySelector<HTMLElement>(`[data-sec="${k}"]`)
    const bar = main.querySelector<HTMLElement>('.adm-secbar')?.offsetHeight ?? 0
    main.scrollTo({ top: first || !el ? 0 : el.offsetTop - bar - 8, behavior: smooth && document.documentElement.dataset.motion !== 'lite' ? 'smooth' : 'auto' })
  }, [tabs, pageOf])
  const show = useCallback((k: AdminKey) => {
    if (pageOf(k) === pageOf(tab)) { pin.current = k; setTab(k); scrollToSec(k, true); return }
    guard(() => { dirty.current.clear(); pin.current = k; setTab(k) })
  }, [pageOf, tab, scrollToSec, guard])
  const go = useCallback((key: string) => {
    const k = ALIASES[key] ?? (key as AdminKey)
    if (tabs.some((t) => t.key === k)) show(k)
  }, [tabs, show])
  const openPage = pageOf(tab)
  useLayoutEffect(() => {
    if (pin.current) scrollToSec(pin.current)
    const stack = stackRef.current
    if (!stack || typeof ResizeObserver === 'undefined') return
    let first = true
    const ro = new ResizeObserver(() => { if (first) { first = false; return } if (pin.current) scrollToSec(pin.current) })
    ro.observe(stack)
    return () => ro.disconnect()
  }, [openPage, scrollToSec])
  const unpin = () => { pin.current = null }
  const onMainScroll = () => {
    const main = mainRef.current
    if (!main || pin.current) return
    const secs = [...main.querySelectorAll<HTMLElement>('[data-sec]')]
    if (secs.length < 2) return
    const bar = main.querySelector<HTMLElement>('.adm-secbar')?.offsetHeight ?? 0
    let cur = secs[0]
    for (const el of secs) if (el.offsetTop - bar - main.clientHeight * 0.3 <= main.scrollTop) cur = el
    if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) cur = secs[secs.length - 1]
    const k = cur.dataset.sec as AdminKey
    if (k !== tab) setTab(k)
  }
  const hasKey = useCallback((key: string) => tabs.some((t) => t.key === (ALIASES[key] ?? key)), [tabs])
  const canDrawer = can(me, 'view_users')
  const openUser = useCallback((id: number) => { if (canDrawer) setDrawerUser(id) }, [canDrawer])
  const openChat = useCallback((id: number) => { setFocusConv(id); show('conversations') }, [show])
  const requestClose = () => guard(onClose)
  useBackLayer(true, requestClose)

  const ctx: Ctx = {
    me, openUser, openChat, go, hasKey, openFlags,
    setDirty: () => undefined, // each part gets its own below
    focusConversation: focusConv,
    consumeConversation: () => setFocusConv(null),
  }
  // One stable callback per part, so a part's effect on it does not run on every render.
  const dirtyFns = useRef(new Map<AdminKey, (d: boolean) => void>())
  const dirtyFor = (k: AdminKey) => {
    let f = dirtyFns.current.get(k)
    if (!f) { f = (d) => { if (d) dirty.current.add(k); else dirty.current.delete(k) }; dirtyFns.current.set(k, f) }
    return f
  }
  const active = tabs.find((t) => t.key === tab)
  const [navW, setNavW] = useWidth('sc-width-admin', 200, () => Math.min(460, window.innerWidth * 0.4))
  const [navHid, toggleNav] = useTucked('sc-hide-admin')
  const narrow = useMedia('(max-width: 860px)')
  const navTucked = navHid && !narrow
  const [navQ, setNavQ] = useState('')
  const navHits = useMemo(() => {
    const q = navQ.trim().toLowerCase()
    if (!q) return []
    const page = (id: string) => PAGES.find((p) => p.id === id)?.label ?? ''
    return tabs.filter((t) => `${t.label} ${t.hint} ${page(t.page)}`.toLowerCase().includes(q))
  }, [navQ, tabs])

  return (
    <ToastProvider>
      <div className="adm-root ds-root" data-nav={navTucked ? 'hidden' : undefined} style={navW && !narrow ? { ['--adm-nav' as string]: `${navW}px` } : undefined} role="dialog" aria-modal="true" aria-label="Admin console" data-testid="admin-console">
        <nav className="adm-nav ds-glass" inert={navTucked} role="tablist" aria-label="Admin sections" aria-orientation="vertical">
          <div className="adm-nav-head">
            <IconButton label="Close admin" size="sm" data-testid="admin-close" onClick={requestClose}><Icon name="chevron-left" size={18} /></IconButton>
            <span>Admin</span>
          </div>
          <label className="adm-nav-search">
            <Icon name="search" size={16} />
            <input type="search" placeholder="Jump to…" aria-label="Search admin sections" data-testid="admin-quick-search" value={navQ}
              onChange={(e) => setNavQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && navHits[0]) { go(navHits[0].key); setNavQ('') } if (e.key === 'Escape') setNavQ('') }} />
          </label>
          {navQ.trim() ? (navHits.length ? navHits.map((t) => (
            <NavBtn key={t.key} def={t} sub label={t.label} selected={tab === t.key} current={tab === t.key} onClick={() => { go(t.key); setNavQ('') }} />
          )) : <p className="adm-sub adm-nav-none">Nothing matches.</p>) : PAGES.map((p) => {
            const inPage = tabs.filter((t) => t.page === p.id)
            if (!inPage.length) return null
            const [first] = inPage
            const pageActive = inPage.some((t) => t.key === tab)
            const multi = inPage.length > 1
            // One entry per page; a page with several parts lists them underneath only while it is open.
            return (
              <div key={p.id} style={{ display: 'contents' }}>
                <NavBtn def={first} icon={p.icon} label={p.label} selected={pageActive} current={pageActive && !multi} onClick={() => { if (!pageActive) go(first.key) }}
                  count={inPage.some((t) => t.key === 'moderation') ? openFlags : first.key === 'powers' ? waiting : null} pageId={multi ? p.id : undefined} />
                {multi && pageActive && inPage.map((t) => <NavBtn key={t.key} def={t} sub label={t.label} selected={tab === t.key} current={tab === t.key} onClick={() => go(t.key)} />)}
              </div>
            )
          })}
        </nav>
        {!narrow && <ResizeEdge edge="right" className="adm-nav-edge" label="admin menu" tucked={navTucked} measure={() => navW ?? 248} onWidth={setNavW} onToggle={toggleNav} />}

        <main className="adm-main" role="tabpanel" id="admin-panel" tabIndex={-1} ref={mainRef} onScroll={onMainScroll} onWheel={unpin} onTouchMove={unpin} onKeyDown={unpin} onPointerDown={unpin}>
          {active ? (() => {
            const page = PAGES.find((p) => p.id === active.page)
            const parts = tabs.filter((t) => t.page === active.page)
            return (
              <>
                <header className="adm-page-head">
                  <div>
                    <h2 className="admin-page-title">{parts.length > 1 ? page?.label : active.label}</h2>
                    {parts.length === 1 && <p>{active.hint}</p>}
                  </div>
                  <span className="adm-only-narrow"><IconButton label="Close admin" onClick={requestClose}><Icon name="close" /></IconButton></span>
                </header>
                {parts.length > 1 && (
                  <div className="adm-secbar" role="group" aria-label={`${page?.label ?? ''} parts`}>
                    {parts.map((t) => (
                      <button key={t.key} type="button" className="adm-pill" aria-pressed={t.key === tab} data-testid={`admin-chip-${t.key}`} onClick={() => go(t.key)}>{t.label}</button>
                    ))}
                  </div>
                )}
                <div ref={stackRef} key={active.page}>
                  {parts.map((t) => (
                    <LazySection key={t.key} id={t.key} label={t.label} rootRef={mainRef} force={t.key === tab}>
                      {parts.length > 1 && <div className="adm-sec-head"><h3>{t.label}</h3><p className="adm-sub">{t.hint}</p></div>}
                      <ErrorBoundary label={`The ${t.label} part`} resetKey={t.key}>
                        <Suspense fallback={<p className="adm-sub">Loading...</p>}>{t.render({ ...ctx, setDirty: dirtyFor(t.key) })}</Suspense>
                      </ErrorBoundary>
                    </LazySection>
                  ))}
                </div>
              </>
            )
          })() : (
            <div className="adm-empty"><strong>Nothing open to you yet</strong><span>Ask the owner for the permissions you need.</span></div>
          )}
        </main>

        <Sheet open={drawerUser != null} onClose={() => setDrawerUser(null)} title="Person" side="right">
          {drawerUser != null && <UserDrawer key={drawerUser} me={me} userId={drawerUser} onClose={() => setDrawerUser(null)} />}
        </Sheet>

        <Dialog
          open={!!confirm}
          onClose={() => setConfirm(null)}
          title="Leave without saving?"
          actions={<>
            <Button variant="secondary" onClick={() => setConfirm(null)}>Keep editing</Button>
            <Button variant="danger" onClick={() => { dirty.current.clear(); const n = confirm?.next; setConfirm(null); n?.() }}>Discard changes</Button>
          </>}
        >
          <p className="adm-dialog-body">You have changes that are not saved. If you leave now they are lost.</p>
        </Dialog>
      </div>
    </ToastProvider>
  )
}

/** A page part that mounts (and loads its data) only once it is near the screen, or when it was asked for. */
function LazySection({ id, label, rootRef, force, children }: { id: string; label: string; rootRef: React.RefObject<HTMLElement | null>; force: boolean; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const [seen, setSeen] = useState(force || typeof IntersectionObserver === 'undefined')
  if (force && !seen) setSeen(true)
  useEffect(() => {
    if (seen || !ref.current) return
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true) }, { root: rootRef.current, rootMargin: '250px 0px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [seen, rootRef])
  return (
    <section ref={ref} className="adm-sec" data-sec={id} aria-label={label} style={seen ? undefined : { minHeight: '60vh' }}>
      {seen ? children : null}
    </section>
  )
}

function NavBtn({ def, icon, label, selected, current, sub, onClick, count, pageId }: { def: TabDef; icon?: IconName; label: string; selected: boolean; current: boolean; sub?: boolean; onClick: () => void; count?: number | null; pageId?: string }) {
  return (
    <button
      type="button"
      role="tab"
      id={pageId ? `admin-pagebtn-${pageId}` : `admin-tabbtn-${def.key}`}
      aria-selected={selected}
      aria-controls="admin-panel"
      aria-current={current ? 'page' : undefined}
      className={`adm-navbtn${sub ? ' adm-navbtn--sub' : ''}`}
      data-testid={pageId ? `admin-page-${pageId}` : `admin-tab-${def.key}`}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={18} />}
      <span>{label}</span>
      {count != null && count > 0 && <Badge kind="unread" className="adm-count">{count}</Badge>}
    </button>
  )
}

export { AdminApp }
