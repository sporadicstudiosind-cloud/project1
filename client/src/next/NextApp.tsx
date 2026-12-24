import './styles' // first: every 1.5 stylesheet, in a fixed order
import { AnnouncementsDialog, ChatInfoSheet, DiscoverDialog, GroupSettings, NewDmDialog, NewGroupDialog, ProfileCard, SavedDialog, SearchModal, SettingsSheet } from './shell/later'
import { warmLater } from '../part'
import { withFullStyles } from '../fullStyles'
import { ResizeEdge, useWidth } from '../ds/resize'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { otherMember, type SidebarTab } from '../conv'
import { useAppState } from '../hooks'
import { useFlagBadge } from '../modstate'
import { getEffectsPref } from '../motion'
import { SPECTATE_EVENT, startSpectate, stopSpectate, type SpectateRequest } from '../spectate'
import { VIEW_AS_EVENT } from '../viewAs'
import { errorMessage } from '../api'
import { toast } from '../ui'
import type { Dialog, Me } from '../types'
import { usePanelState } from '../components/panel/panelState'
import { OPEN_ADMIN_EVENT } from '../components/panel/panelEvents'
import { ProfileLayer } from '../components/panel/ProfileLayer'
import { CREDITS_EVENT, type CreditsTab } from '../invite'
import { useSettingsEvents } from '../components/settings/openSettings'
import type { SettingsTab } from '../components/settings/tabs'
import { readStoredTab } from '../components/sidebar/sidebarPrefs'
import { AnnouncementBanner } from '../components/moderation/AnnouncementBanner'
import { ViewAsBanner } from '../components/ViewAsBanner'
import { can, hasConsoleSections } from '../components/admin/access'
import { ToastProvider, applyGlassLevel, detectGlassLevel } from '../ds'
import { ChatPane } from './chat/ChatPane'
import { useCollapsed, setCollapsed, useIsMobile } from './shell/hooks'
import { NotificationsSheet, PinnedSheet } from './shell/Sheets'
import { InviteSheet } from './shell/InviteSheet'
import * as chatLater from './chat/later'
import * as shellLater from './shell/later'
import { BringGroup } from './shell/BringGroup'
import { WATCH_EVENT, WatchPicker } from './shell/WatchPicker'
import { NextSidebar } from './shell/Sidebar'
import { CallBar, IncomingCall } from './shell/CallBar'
import { TopBar } from './shell/TopBar'
import { HomeFeed } from './shell/HomeFeed'
import { UserBar } from './shell/UserBar'
import { AlertsPage, leaveChat, PhoneTabs, YouPage, type PhoneTab } from './shell/PhoneShell'
import { isPhone, usePhoneKeyboard } from '../backstack'
import { useStaffWaiting } from '../staffWaiting'
import { useApplyTheme, storedThemeId, loadThemeState, sceneGate, maxGate, storedUltra, applyUltra, applyMotion } from './themes'
import { startMotion } from './motion'

// The admin app is another agent's file; accept a default or a named export.
// Sheets, dialogs and pickers are fetched the first time they open, or quietly a few seconds after the app is up.
const WARM = [...Object.values(chatLater), ...Object.values(shellLater)]

const AdminApp = lazy(() =>
  withFullStyles(import('./admin/AdminApp')).then((m) => {
    const mod = m as unknown as { default?: React.ComponentType<AdminProps>; AdminApp?: React.ComponentType<AdminProps> }
    return { default: (mod.default ?? mod.AdminApp) as React.ComponentType<AdminProps> }
  }),
)
interface AdminProps { me: Me; onClose: () => void; initialUserId?: number; initialTab?: string }

type NextDialog = Dialog | { kind: 'credits'; tab: CreditsTab } | { kind: 'watch'; member: { id: number; username: string; name: string } | null } | { kind: 'pinned' } | { kind: 'notifs' }

/** 1.4's motion setting is Auto/Full/Lite per device; 1.5 adds MAX. A stored 'sc-motion' (or a user field) wins. */
function motionTier(me: Me): 'lite' | 'full' | 'max' {
  const v = me.prefs?.motion
  let stored: string | null = null
  try { stored = localStorage.getItem('sillychat-next-motion') ?? localStorage.getItem('sc-motion') } catch { /* ignore */ }
  const pick = v ?? stored
  if (pick === 'lite' || pick === 'full' || pick === 'max') return pick
  return getEffectsPref() === 'lite' ? 'lite' : 'full'
}

const VIEWS = ['chats', 'home', 'alerts', 'you', 'chat']

export default function NextApp({ me }: { me: Me }) {
  const state = useAppState()
  const flags = useFlagBadge()
  const mobile = useIsMobile()
  const collapsedPref = useCollapsed()
  const collapsed = collapsedPref && !mobile
  const [sideW, setSideW] = useWidth('sc-width-chats', 240, () => Math.min(560, window.innerWidth * 0.45))
  const [tab, setTab] = useState<SidebarTab>(readStoredTab)
  const [dialog, setDialog] = useState<NextDialog | null>(null)
  const [settings, setSettings] = useState<{ tab: SettingsTab; seq: number } | null>(null)
  const [phoneTab, setPhoneTab] = useState<PhoneTab>('chats')
  usePhoneKeyboard(mobile)
  // Phones open on Chats. Someone with no chats of their own yet starts on Home instead: the welcome, who invited them, what to do.
  const startSet = useRef(false)
  useEffect(() => {
    const all = Object.values(state.conversations)
    if (startSet.current || !all.length) return
    startSet.current = true
    if (!all.some((c) => !c.isGlobal)) setPhoneTab('home')
  }, [state.conversations])

  const spectateConv = state.spectate?.conversation
  const active = spectateConv ?? (state.activeId !== null ? state.conversations[state.activeId] : undefined)
  const staff = me.role === 'owner' || me.role === 'admin'

  // Colour scheme (1.4 'sillychat-theme' mode, else the OS) + the chosen theme palette go on <html>; live on change.
  useApplyTheme(me.theme ?? storedThemeId())

  // Motion tier + glass level live on <html> for the ds tokens.
  const tier = motionTier(me)
  useEffect(() => {
    document.documentElement.dataset.motion = tier
    applyGlassLevel(detectGlassLevel())
  }, [tier])

  // The account's ULTRA effect (prefs) wins over this device's last choice.
  useEffect(() => { const u = me.prefs?.ultra; if (u && u !== storedUltra()) applyUltra(u) }, [me.prefs?.ultra])
  useEffect(() => { if (me.prefs?.motion) applyMotion(me.prefs.motion) }, [me.prefs?.motion])

  // Drop ULTRA / MAX left on this device after an unlock was taken away.
  useEffect(() => {
    loadThemeState().then((s) => {
      if (storedUltra() !== 'off' && !sceneGate(s, storedUltra()).unlocked) applyUltra('off')
      if (document.documentElement.dataset.motion === 'max' && !maxGate(s).unlocked) applyMotion('full')
    }, () => undefined)
  }, [])

  const openSettings = useCallback((t?: SettingsTab) => {
    // Phones: settings are a list on the You page; only a named section opens as a page of its own.
    if (!t && isPhone()) { setPhoneTab('you'); leaveChat(); return }
    setSettings((p) => ({ tab: t ?? 'profile', seq: (p?.seq ?? 0) + 1 }))
  }, [])
  useSettingsEvents(openSettings)

  useEffect(() => {
    const onAdmin = (e: Event) => {
      const userId = (e as CustomEvent<{ userId?: number }>).detail?.userId
      setDialog({ kind: 'admin', ...(typeof userId === 'number' ? { userId } : {}) })
    }
    const onSearch = () => setDialog({ kind: 'search' })
    window.addEventListener(OPEN_ADMIN_EVENT, onAdmin)
    window.addEventListener('sillychat:open-search', onSearch)
    return () => { window.removeEventListener(OPEN_ADMIN_EVENT, onAdmin); window.removeEventListener('sillychat:open-search', onSearch) }
  }, [])

  // Admin "Watch live" / "Spectate" and "View as": close the console, then open the chat read-only / swap to that user.
  // (1.5 never listened for these, so the buttons did nothing.)
  useEffect(() => {
    const onSpectate = (e: Event) => {
      const d = (e as CustomEvent<SpectateRequest>).detail
      if (!d?.conversationId) return
      setDialog(null)
      startSpectate(d.conversationId, d.reason).catch((err) => toast.error(errorMessage(err)))
    }
    // View-as is started by App (always mounted); here it only closes the 1.5 dialog.
    const onViewAs = () => { setDialog(null) }
    window.addEventListener(SPECTATE_EVENT, onSpectate)
    window.addEventListener(VIEW_AS_EVENT, onViewAs)
    return () => { window.removeEventListener(SPECTATE_EVENT, onSpectate); window.removeEventListener(VIEW_AS_EVENT, onViewAs) }
  }, [])

  useEffect(() => {
    const on = (e: Event) => { setSettings(null); setDialog({ kind: 'credits', tab: (e as CustomEvent<CreditsTab>).detail }) }
    window.addEventListener(CREDITS_EVENT, on)
    return () => window.removeEventListener(CREDITS_EVENT, on)
  }, [])

  // Watch any chat: from the keyboard, a profile, the menu or Home, whatever is open.
  const canWatch = can(me, 'view_conversations') && can(me, 'spectate_conversations')
  useEffect(() => {
    if (!canWatch) return
    const on = (e: Event) => setDialog({ kind: 'watch', member: (e as CustomEvent).detail ?? null })
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') { e.preventDefault(); setDialog({ kind: 'watch', member: null }) } }
    window.addEventListener(WATCH_EVENT, on)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener(WATCH_EVENT, on); window.removeEventListener('keydown', key) }
  }, [canWatch])

  const infoOpen = usePanelState().open
  const infoWas = useRef(false)
  if (infoOpen) infoWas.current = true
  const infoUsed = infoWas.current

  const onDialog = useCallback((d: Dialog) => {
    if (d.kind === 'settings') openSettings()
    else setDialog(d)
  }, [openSettings])
  const close = () => setDialog(null)

  const other = active && active.type === 'dm' ? otherMember(active, me.id) : undefined
  const view = !mobile ? undefined : active ? 'chat' : phoneTab
  // Phones: where the last move came from, so pages slide the way the tabs are laid out (motion.css).
  const trail = useRef<{ view: typeof view; from?: typeof view }>({ view })
  if (trail.current.view !== view) trail.current = { view, from: trail.current.view }
  const from = trail.current.from
  const go = !from || !view ? undefined : VIEWS.indexOf(view) > VIEWS.indexOf(from) ? 'on' : 'back'
  useEffect(startMotion, [])
  useEffect(() => warmLater(WARM), [])
  const blocked = other ? state.blockedIds.includes(other.id) : false
  const waiting = useStaffWaiting()
  const showAdmin = hasConsoleSections(me)

  // Collapse animates the main pane with a transform only (see shell.css); remember that a change happened.
  const [slide, setSlide] = useState(0)
  const firstSlide = useRef(true)
  useEffect(() => {
    if (firstSlide.current) { firstSlide.current = false; return }
    setSlide((n) => n + 1)
  }, [collapsed])

  return (
    <ToastProvider>
      <div className="nx-root ds-root" data-collapsed={collapsed ? '' : undefined} data-mobile={mobile ? '' : undefined} style={sideW && !mobile ? { ['--nx-side' as string]: `${sideW}px` } : undefined}>
        <AnnouncementBanner />
        <ViewAsBanner />
        {me.powersFrozen && me.role !== 'user' && <div className="nx-banner nx-banner--paused" role="status" data-testid="powers-paused">The owner has paused your staff powers for now. Everything else works as usual.</div>}
        <div className="nx-shell" data-view={view} data-from={from} data-go={go}>
          <div className={`nx-nav${mobile ? ' is-page' : ''}`} inert={mobile && view !== 'chats'}>
            <div className="nx-sidebar" data-collapsed={collapsed ? '' : undefined} inert={collapsed}>
              <NextSidebar me={me} tab={tab} onTab={setTab} onDialog={onDialog} onOpened={() => undefined} phone={mobile}
                onHome={leaveChat} homeActive={!active}
                showAdmin={showAdmin} adminCount={(can(me, 'review_flags') ? flags : 0) + (me.role === 'owner' ? waiting : 0)} onAdmin={() => setDialog({ kind: 'admin' })} />
              {!mobile && !collapsed && <ResizeEdge edge="right" className="nx-side-edge" label="chat list" measure={() => sideW ?? 312} onWidth={setSideW} onToggle={() => setCollapsed(true)} />}
              {!mobile && <UserBar me={me} onSettings={(t) => openSettings(t)} onNotifs={() => setDialog({ kind: 'notifs' })} />}
            </div>
            {collapsed && <ResizeEdge edge="right" className="nx-side-edge" label="chat list" tucked measure={() => 0} onWidth={() => undefined} onToggle={() => setCollapsed(false)} />}
          </div>

          {view === 'alerts' && <AlertsPage />}
          {view === 'you' && <YouPage me={me} onSettings={openSettings} onDialog={onDialog} />}
          {(!mobile || view === 'chat' || view === 'home') && <main className="nx-main">
            <div className="nx-slide" data-slide={slide === 0 ? undefined : slide % 2 ? 'a' : 'b'} data-dir={collapsed ? 'out' : 'in'}>
              <TopBar
                me={me}
                conv={active}
                spectating={!!spectateConv}
                collapsed={collapsed}
                mobile={mobile}
                onBack={() => { if (spectateConv) stopSpectate(); leaveChat() }}
                onExpand={() => setCollapsed(false)}
                onSearch={() => setDialog({ kind: 'search' })}
                onPinned={() => setDialog({ kind: 'pinned' })}
                onExitSpectate={stopSpectate}
                blocked={blocked}
                staff={staff}
                onDialog={onDialog}
              />
              <div className="nx-pane">
                <CallBar me={me} />
                {active ? (
                  <ChatPane key={active.id} conversationId={active.id} />
                ) : (
                  <HomeFeed me={me} flagCount={can(me, 'review_flags') ? flags : 0} onAction={(a) => {
                    if (a.kind === 'settings') openSettings(a.tab)
                    else if (a.kind === 'admin') setDialog({ kind: 'admin', tab: a.tab })
                    else if (a.kind === 'watch') setDialog({ kind: 'watch', member: null })
                    else if (a.kind === 'notifs' && mobile) setPhoneTab('alerts')
                    else setDialog({ kind: a.kind })
                  }} />
                )}
              </div>
            </div>
          </main>}
          {mobile && view !== 'chat' && view !== 'home' && <CallBar me={me} />}
          {mobile && view !== 'chat' && <PhoneTabs me={me} tab={phoneTab} onTab={setPhoneTab} />}
        </div>

        {active && !spectateConv && infoUsed && (
          <ChatInfoSheet conv={active} meId={me.id} staff={staff} onGroupSettings={() => setDialog({ kind: 'group', conversationId: active.id })} />
        )}
        {settings && <SettingsSheet key={settings.seq} me={me} tab={settings.tab} onClose={() => setSettings(null)} />}
        <NotificationsSheet nudge={dialog} open={dialog?.kind === 'notifs'} onClose={close} />
        {dialog?.kind === 'pinned' && active && <PinnedSheet nudge={dialog} conv={active} onClose={close} />}
        {dialog?.kind === 'admin' && (
          <Suspense fallback={<div className="nx-admin-loading nx-muted-text" role="status">Loading admin…</div>}>
            <AdminApp me={me} onClose={close} initialUserId={dialog.userId} initialTab={dialog.tab} />
          </Suspense>
        )}
        {dialog?.kind === 'newDm' && <NewDmDialog onClose={close} />}
        {dialog?.kind === 'newGroup' && <NewGroupDialog onClose={close} />}
        {dialog?.kind === 'discover' && <DiscoverDialog onClose={close} />}
        {dialog?.kind === 'watch' && <WatchPicker member={dialog.member} onClose={close} />}
        <InviteSheet me={me} nudge={dialog} open={dialog?.kind === 'invite' || dialog?.kind === 'credits'} startTab={dialog?.kind === 'credits' ? dialog.tab : 'invite'} onClose={close} />
        {dialog?.kind === 'search' && <SearchModal me={me} onClose={close} />}
        {dialog?.kind === 'saved' && <SavedDialog me={me} onClose={close} />}
        {dialog?.kind === 'announcements' && <AnnouncementsDialog me={me} onClose={close} />}
        {dialog?.kind === 'group' && <GroupSettings conversationId={dialog.conversationId} me={me} onClose={close} />}
        <BringGroup />
        <IncomingCall />
        <ProfileLayer card={ProfileCard} />
      </div>
    </ToastProvider>
  )
}
