import { startViewAs, VIEW_AS_EVENT } from './viewAs'
import { ViewAsBanner } from './components/ViewAsBanner'
import { setSidebarCollapsed, useSidebarCollapsed } from './sidebarCollapse'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

// 1.5: lazy so 1.4 users download none of it.
const NextApp = lazy(() => import('./next/NextApp'))
// 1.5 opt-in. ?next=0 always switches back to 1.4 on this device (escape hatch); ?next=1 turns it on, owner only.
const nextLocal = (): string | null => { try { return localStorage.getItem('sc-next') } catch { return null } }
const nextOn = (user: Me) => {
  try {
    const q = new URLSearchParams(location.search).get('next')
    if (q === '0') localStorage.setItem('sc-next', '0')
    if (q === '1' && user.role === 'owner') localStorage.setItem('sc-next', '1')
  } catch { /* storage blocked */ }
  const local = nextLocal()
  if (local === '0') return false
  return (user as any).nextAccess === true || local === '1'
}
import './App.css'
import { actions } from './actions'
import { UiHosts } from './ui'
import { applyPalette, checkUnlocks, chooseTheme, effectivePalette } from './palette'
import { InAppPings } from './components/InAppPings'
import { PrivacyPolicy, usePrivacyRoute } from './components/PrivacyPolicy'
import { TermsOfService, useTermsRoute } from './components/TermsOfService'
import { useAppState } from './hooks'
import { startRealtime } from './realtime'
import type { Conversation, Dialog, Me } from './types'
import { AuthPage } from './components/AuthPage'
import { NextBoot, NextLogin, nextUiOn } from './next/screens/lazy' // ---- 1.5 opt-in ----
import { AdminConsole } from './components/admin/AdminConsole'
import { AnnouncementBanner } from './components/moderation/AnnouncementBanner'
import { ChatView } from './components/ChatView'
import { GroupSettings } from './components/GroupSettings'
import { NewDmDialog } from './components/NewDmDialog'
import { DiscoverDialog } from './components/DiscoverDialog'
import { SavedDialog } from './components/SavedDialog'
import { NewGroupDialog } from './components/NewGroupDialog'
import { SearchModal } from './components/SearchModal'
import { Sidebar } from './components/Sidebar'
import { SettingsLauncher, openSettings } from './components/settings/SettingsLauncher'
import { ProfileLayer } from './components/panel/ProfileCard'
import { OPEN_ADMIN_EVENT } from './components/panel/panelEvents'
import { SPECTATE_EVENT, startSpectate, stopSpectate, type SpectateRequest } from './spectate' // ---- spectate ----
import { errorMessage } from './api'
import { toast } from './ui'
// ---- v3:SHELL ----
import { MaintenanceScreen } from './components/shell/MaintenanceScreen'
import { QuickSwitcher } from './components/shell/QuickSwitcher'
import { ShortcutsHelp } from './components/shell/ShortcutsHelp'
import { WelcomePanel } from './components/shell/WelcomePanel'
import { clearMaintenance, useApiMaintenance } from './components/shell/maintenance'
import { useDeviceBlocked } from './components/shell/deviceBlock' // ---- device ban ----
import { DeviceBlockedScreen } from './components/shell/DeviceBlockedScreen'
import { NameHeldScreen } from './components/shell/NameHeldScreen' // ---- name holds ----
import { formatDocumentTitle, refreshServerMeta, totalUnread, useServerMeta } from './components/shell/meta'
import { useGlobalShortcuts } from './components/shell/useGlobalShortcuts'
import { useRouting } from './components/shell/useRouting'
import './components/shell/shell.css'
import { AnnouncementsDialog } from './components/announce/AnnouncementsDialog' // ---- announcements ----
// ---- end v3:SHELL ----

// Live settings (branding, maintenance) are re-read this often while signed in and visible.
const META_REFRESH_MS = 120_000
const SEARCH_EVENT = 'sillychat:open-search'

export default function App() {
  const state = useAppState()
  const meta = useServerMeta()
  const apiMaintenance = useApiMaintenance()
  const deviceBlocked = useDeviceBlocked() // ---- device ban ----
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [bootDone, setBootDone] = useState(() => !nextUiOn()) // ---- 1.5 opt-in ----
  const [stillDown, setStillDown] = useState(false)

  const me = state.me
  const authed = me !== null
  // Admins keep working through maintenance; everyone else sees the maintenance screen.
  const blocked = authed && me.role !== 'admin' && me.role !== 'owner' && (meta.maintenance.on || apiMaintenance !== null)

  useRouting(me?.id ?? null)

  const modalOpen = dialog !== null || switcherOpen || helpOpen
  useGlobalShortcuts({
    enabled: authed && !blocked,
    modalOpen,
    onSwitcher: () => setSwitcherOpen((open) => !open),
    onHelp: () => setHelpOpen(true),
    onSearch: () => (me && nextOn(me) ? window.dispatchEvent(new Event('sillychat:open-search')) : setDialog({ kind: 'search' })),
  })

  // Dialogs that the sidebar and others request. Settings is owned by SettingsLauncher.
  const openDialog = useCallback((next: Dialog) => {
    if (next.kind === 'settings') openSettings()
    else setDialog(next)
  }, [])

  useEffect(() => {
    void actions.bootstrap()
  }, [])

  useEffect(() => {
    void refreshServerMeta()
  }, [])

  useEffect(() => {
    if (!authed) return
    return startRealtime()
  }, [authed])

  useEffect(() => {
    if (!authed) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshServerMeta()
    }, META_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [authed])

  // A profile card's "Open in admin console" deep-links to that person's user drawer.
  useEffect(() => {
    const onOpenAdmin = (e: Event) => {
      const userId = (e as CustomEvent<{ userId?: number }>).detail?.userId
      setDialog({ kind: 'admin', ...(typeof userId === 'number' ? { userId } : {}) })
    }
    window.addEventListener(OPEN_ADMIN_EVENT, onOpenAdmin)
    return () => window.removeEventListener(OPEN_ADMIN_EVENT, onOpenAdmin)
  }, [])

  // ---- view as ---- close the console, then swap the UI to the chosen user (read-only)
  useEffect(() => {
    const onViewAs = (e: Event) => {
      const id = (e as CustomEvent<number>).detail
      if (!id) return
      setDialog(null)
      startViewAs(id).catch((err) => toast.error(errorMessage(err)))
    }
    window.addEventListener(VIEW_AS_EVENT, onViewAs)
    return () => window.removeEventListener(VIEW_AS_EVENT, onViewAs)
  }, [])

  // ---- spectate ---- the admin console's "Spectate live": close the console and open the chat read-only.
  useEffect(() => {
    const onSpectate = (e: Event) => {
      const detail = (e as CustomEvent<SpectateRequest>).detail
      if (!detail?.conversationId) return
      setDialog(null)
      startSpectate(detail.conversationId, detail.reason).catch((err) => toast.error(errorMessage(err)))
    }
    window.addEventListener(SPECTATE_EVENT, onSpectate)
    return () => window.removeEventListener(SPECTATE_EVENT, onSpectate)
  }, [])

  // Any part of the app can ask for global search by dispatching this event.
  useEffect(() => {
    const onSearch = () => setDialog({ kind: 'search' })
    window.addEventListener(SEARCH_EVENT, onSearch)
    return () => window.removeEventListener(SEARCH_EVENT, onSearch)
  }, [])

  const unread = useMemo(() => totalUnread(state.conversations), [state.conversations])
  useEffect(() => {
    document.title = formatDocumentTitle(meta.appName, unread)
  }, [meta.appName, unread])

  // Palette: the account's choice, else the owner's default. Unlock toasts check on sign-in and every 3 minutes.
  const [privacyOpen, closePrivacy] = usePrivacyRoute()
  const [termsOpen, closeTerms] = useTermsRoute()
  const palette = effectivePalette(me, meta.defaultTheme)
  // 1.5 paints its own --ds-* tokens; the 1.4 palette attribute stays off there.
  const inNext = !!me && nextOn(me)
  useEffect(() => { if (inNext) delete document.documentElement.dataset.palette; else applyPalette(palette) }, [palette, inNext])
  const meId = me?.id
  useEffect(() => {
    if (!meId) return
    const use = (id: string) => void chooseTheme(id, meta.defaultTheme).then((u) => actions.applyUser(u)).catch(() => {})
    void checkUnlocks(use)
    const t = window.setInterval(() => void checkUnlocks(use), 180000)
    return () => window.clearInterval(t)
  }, [meId, meta.defaultTheme])

  const retryMaintenance = async () => {
    setRetrying(true)
    setStillDown(false)
    const next = await refreshServerMeta()
    if (next && !next.maintenance.on) {
      clearMaintenance()
      await actions.refreshConversations().catch(() => {})
    } else {
      setStillDown(true)
    }
    setRetrying(false)
  }

  let screen: ReactNode
  if (deviceBlocked) {
    screen = <DeviceBlockedScreen message={deviceBlocked} />
  } else if (state.status === 'loading') {
    screen = (
      <div className="splash">
        <div className="spinner" />
      </div>
    )
  } else if (!me) {
    screen = nextUiOn() ? <NextLogin /> : <AuthPage />
  } else if (me.nameHeld) {
    screen = <NameHeldScreen me={me} /> // ---- name holds ---- hidden until renamed
  } else if (blocked) {
    screen = (
      <MaintenanceScreen
        message={apiMaintenance?.message || meta.maintenance.message}
        retrying={retrying}
        stillDown={stillDown}
        onRetry={() => void retryMaintenance()}
        onLogout={() => void actions.logout()}
      />
    )
  } else if (nextOn(me)) {
    // 1.5 shares the global shortcuts with 1.4: Ctrl/Cmd+K quick switcher and ? shortcut help render here.
    screen = (
      <>
        <Suspense fallback={<div className="splash"><div className="spinner" /></div>}><NextApp me={me} /></Suspense>
        {switcherOpen && <QuickSwitcher me={me} onClose={() => setSwitcherOpen(false)} />}
        {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
      </>
    )
  } else {
    screen = (
      <SignedIn
        me={me}
        dialog={dialog}
        openDialog={openDialog}
        onClose={() => setDialog(null)}
        switcherOpen={switcherOpen}
        setSwitcherOpen={setSwitcherOpen}
        helpOpen={helpOpen}
        setHelpOpen={setHelpOpen}
        active={state.activeId !== null ? state.conversations[state.activeId] : undefined}
        spectating={state.spectate?.conversation}
        appName={meta.appName}
        welcomeMessage={meta.welcomeMessage}
      />
    )
  }

  return (
    <>
      {screen}
      {!bootDone && <NextBoot ready={state.status !== 'loading'} onDone={() => setBootDone(true)} />}
      {!(authed && nextOn(me)) && <SettingsLauncher />}
      <UiHosts />
      {authed && <InAppPings activeId={state.activeId} />}
      {privacyOpen && <PrivacyPolicy onClose={closePrivacy} />}
      {termsOpen && <TermsOfService onClose={closeTerms} />}
    </>
  )
}

interface SignedInProps {
  me: Me
  dialog: Dialog | null
  openDialog: (dialog: Dialog) => void
  onClose: () => void
  switcherOpen: boolean
  setSwitcherOpen: (open: boolean) => void
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  active: Conversation | undefined
  /** ---- spectate ---- a conversation watched read-only; shown instead of the active chat */
  spectating: Conversation | undefined
  appName: string
  welcomeMessage: string
}

function SignedIn({
  me,
  dialog,
  openDialog,
  onClose,
  switcherOpen,
  setSwitcherOpen,
  helpOpen,
  setHelpOpen,
  active,
  spectating,
  appName,
  welcomeMessage,
}: SignedInProps) {
  const sidebarCollapsed = useSidebarCollapsed()
  return (
    <>
      <div className="app-root">
        <AnnouncementBanner />
        <ViewAsBanner />
        <div className={`app${active || spectating ? ' has-active' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
          <Sidebar me={me} onDialog={openDialog} />
          {sidebarCollapsed && (
            <button type="button" className="sidebar-reopen" data-testid="sidebar-expand" aria-label="Show sidebar" title="Show sidebar (Ctrl+B)" onClick={() => setSidebarCollapsed(false)}>
              <span aria-hidden="true">›</span>
            </button>
          )}
          <main className="main">
            {spectating ? (
              <ChatView
                key={`spectate-${spectating.id}`}
                conversation={spectating}
                me={me}
                onBack={stopSpectate}
                onGroupSettings={() => {}}
                spectate
              />
            ) : active ? (
              <ChatView
                key={active.id}
                conversation={active}
                me={me}
                onBack={() => void actions.openConversation(null)}
                onGroupSettings={(conversationId) => openDialog({ kind: 'group', conversationId })}
              />
            ) : (
              <WelcomePanel
                appName={appName}
                welcomeMessage={welcomeMessage}
                onNewDm={() => openDialog({ kind: 'newDm' })}
                onNewGroup={() => openDialog({ kind: 'newGroup' })}
                onSwitcher={() => setSwitcherOpen(true)}
                onShortcuts={() => setHelpOpen(true)}
              />
            )}
          </main>
        </div>
      </div>

      {dialog?.kind === 'newDm' && <NewDmDialog onClose={onClose} />}
      {dialog?.kind === 'discover' && <DiscoverDialog onClose={onClose} />}
      {dialog?.kind === 'admin' && <AdminConsole me={me} onClose={onClose} initialUserId={dialog.userId} />}
      {dialog?.kind === 'newGroup' && <NewGroupDialog onClose={onClose} />}
      {dialog?.kind === 'search' && <SearchModal me={me} onClose={onClose} />}
      {dialog?.kind === 'saved' && <SavedDialog me={me} onClose={onClose} />}
      {dialog?.kind === 'announcements' && <AnnouncementsDialog me={me} onClose={onClose} />}
      {dialog?.kind === 'group' && (
        <GroupSettings conversationId={dialog.conversationId} me={me} onClose={onClose} />
      )}
      {/* The one profile popover layer: every UserLink anywhere in the app opens its card here. */}
      <ProfileLayer />
      {switcherOpen && <QuickSwitcher me={me} onClose={() => setSwitcherOpen(false)} />}
      {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
    </>
  )
}
