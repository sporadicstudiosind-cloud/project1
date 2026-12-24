import { startViewAs, VIEW_AS_EVENT } from './viewAs'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

// Each UI is its own download: 1.5 users never fetch classic 1.4, and the other way round.
const loadNext = () => import('./next/NextApp')
const NextApp = lazy(loadNext)
// Signed in here before: fetch the app's code while the server confirms the account, not after.
try { if (nextUiOn() && localStorage.getItem('sc-in') === '1') void loadNext().catch(() => undefined) } catch { /* storage blocked */ }
const SignedIn = lazy(() => withFullStyles(import('./ClassicApp')))
const AuthPage = part(() => withFullStyles(import('./components/AuthPage')).then((m) => m.AuthPage))
const SettingsLauncher = part(() => import('./components/settings/SettingsLauncher').then((m) => m.SettingsLauncher))
const QuickSwitcher = part(() => import('./components/shell/QuickSwitcher').then((m) => m.QuickSwitcher))
const ShortcutsHelp = part(() => import('./components/shell/ShortcutsHelp').then((m) => m.ShortcutsHelp))
const PrivacyPolicy = part(() => import('./components/PrivacyPolicy').then((m) => m.PrivacyPolicy))
const TermsOfService = part(() => import('./components/TermsOfService').then((m) => m.TermsOfService))
// 1.5 is the default for everyone. ?next=0 (or Settings > Appearance) switches this device to classic 1.4; ?next=1 back.
const nextLocal = (): string | null => { try { return localStorage.getItem('sc-next') } catch { return null } }
const nextOn = (_user: Me) => {
  try {
    const q = new URLSearchParams(location.search).get('next')
    if (q === '0') localStorage.setItem('sc-next', '0')
    if (q === '1') localStorage.setItem('sc-next', '1')
  } catch { /* storage blocked */ }
  return nextLocal() !== '0'
}
import { withFullStyles } from './fullStyles'
import { part } from './part'
import { actions } from './actions'
import { UiHosts } from './ui'
import { applyPalette, checkUnlocks, chooseTheme, effectivePalette } from './palette'
import { InAppPings } from './components/InAppPings'
import { usePrivacyRoute, useTermsRoute } from './components/legal'
import { useAppState } from './hooks'
import { startRealtime } from './realtime'
import type { Dialog, Me } from './types'
import { NextBoot, NextLogin, nextUiOn } from './next/screens/lazy' // ---- 1.5 opt-in ----
import { openSettings } from './components/settings/openSettings'
import { OPEN_ADMIN_EVENT } from './components/panel/panelEvents'
import { SPECTATE_EVENT, startSpectate, type SpectateRequest } from './spectate' // ---- spectate ----
import { errorMessage } from './api'
import { toast } from './ui'
// ---- v3:SHELL ----
import { MaintenanceScreen } from './components/shell/MaintenanceScreen'
import { clearMaintenance, useApiMaintenance } from './components/shell/maintenance'
import { useDeviceBlocked } from './components/shell/deviceBlock' // ---- device ban ----
import { DeviceBlockedScreen } from './components/shell/DeviceBlockedScreen'
import { NameHeldScreen } from './components/shell/NameHeldScreen' // ---- name holds ----
import { formatDocumentTitle, refreshServerMeta, totalUnread, useServerMeta } from './components/shell/meta'
import { useGlobalShortcuts } from './components/shell/useGlobalShortcuts'
import { useRouting } from './components/shell/useRouting'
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

  // Palette: the account's choice, else the owner's default. Unlock toasts check on sign-in and every 5 minutes while the page is in view.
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
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void checkUnlocks(use) }, 300_000)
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
        <Suspense fallback={<div className="splash"><div className="spinner" /></div>}><NextApp key={me.id} me={me} /></Suspense>
        {switcherOpen && <QuickSwitcher me={me} onClose={() => setSwitcherOpen(false)} />}
        {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
      </>
    )
  } else {
    screen = (
      <Suspense fallback={<div className="splash"><div className="spinner" /></div>}><SignedIn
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
      /></Suspense>
    )
  }

  return (
    <>
      {screen}
      {!bootDone && <NextBoot ready={state.status !== 'loading'} onDone={() => setBootDone(true)} />}
      {authed && !nextOn(me) && <SettingsLauncher />}
      <UiHosts />
      {authed && <InAppPings activeId={state.activeId} />}
      {privacyOpen && <PrivacyPolicy onClose={closePrivacy} />}
      {termsOpen && <TermsOfService onClose={closeTerms} />}
    </>
  )
}
