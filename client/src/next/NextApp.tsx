import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { otherMember, type SidebarTab } from '../conv'
import { useAppState } from '../hooks'
import { getEffectsPref } from '../motion'
import { stopSpectate } from '../spectate'
import type { Dialog, Me } from '../types'
import { OPEN_ADMIN_EVENT } from '../components/panel/panelEvents'
import { ProfileLayer } from '../components/panel/ProfileCard'
import { useSettingsEvents } from '../components/settings/SettingsLauncher'
import type { SettingsTab } from '../components/settings/tabs'
import { readStoredTab } from '../components/sidebar/sidebarPrefs'
import { AnnouncementBanner } from '../components/moderation/AnnouncementBanner'
import { ViewAsBanner } from '../components/ViewAsBanner'
import { hasConsoleSections } from '../components/admin/AdminConsole'
import { can } from '../components/admin/access'
import { WelcomePanel } from '../components/shell/WelcomePanel'
import { useServerMeta } from '../components/shell/meta'
import { NewDmDialog } from '../components/NewDmDialog'
import { NewGroupDialog } from '../components/NewGroupDialog'
import { DiscoverDialog } from '../components/DiscoverDialog'
import { SearchModal } from '../components/SearchModal'
import { SavedDialog } from '../components/SavedDialog'
import { GroupSettings } from '../components/GroupSettings'
import { AnnouncementsDialog } from '../components/announce/AnnouncementsDialog'
import { Sheet, ToastProvider, applyGlassLevel, detectGlassLevel } from '../ds'
import { ChatPane } from './chat/ChatPane'
import { ChatDock } from './shell/ChatDock'
import { ChatInfoSheet } from './shell/ChatInfoSheet'
import { useCollapsed, setCollapsed, useIsMobile } from './shell/hooks'
import { Rail } from './shell/Rail'
import { NotificationsSheet, PinnedSheet, SettingsSheet } from './shell/Sheets'
import { NextSidebar } from './shell/Sidebar'
import { TopBar } from './shell/TopBar'
import { UserBar } from './shell/UserBar'
import { useApplyTheme, storedThemeId } from './themes'
import './shell/shell.css'

// The admin app is another agent's file; accept a default or a named export.
const AdminApp = lazy(() =>
  import('./admin/AdminApp').then((m) => {
    const mod = m as unknown as { default?: React.ComponentType<AdminProps>; AdminApp?: React.ComponentType<AdminProps> }
    return { default: (mod.default ?? mod.AdminApp) as React.ComponentType<AdminProps> }
  }),
)
interface AdminProps { me: Me; onClose: () => void; initialUserId?: number }

type NextDialog = Dialog | { kind: 'pinned' } | { kind: 'notifs' }

/** 1.4's motion setting is Auto/Full/Lite per device; 1.5 adds MAX. A stored 'sc-motion' (or a user field) wins. */
function motionTier(me: Me): 'lite' | 'full' | 'max' {
  const v = (me as unknown as { motion?: string }).motion
  let stored: string | null = null
  try { stored = localStorage.getItem('sc-motion') } catch { /* ignore */ }
  const pick = v ?? stored
  if (pick === 'lite' || pick === 'full' || pick === 'max') return pick
  return getEffectsPref() === 'lite' ? 'lite' : 'full'
}

export default function NextApp({ me }: { me: Me }) {
  const state = useAppState()
  const meta = useServerMeta()
  const mobile = useIsMobile()
  const collapsedPref = useCollapsed()
  const collapsed = collapsedPref && !mobile
  const [tab, setTab] = useState<SidebarTab>(readStoredTab)
  const [dialog, setDialog] = useState<NextDialog | null>(null)
  const [settings, setSettings] = useState<{ tab: SettingsTab; seq: number } | null>(null)
  const [navOpen, setNavOpen] = useState(false)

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

  const openSettings = useCallback((t?: SettingsTab) => setSettings((p) => ({ tab: t ?? 'profile', seq: (p?.seq ?? 0) + 1 })), [])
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

  // A chat change closes the mobile slide-over.
  useEffect(() => setNavOpen(false), [state.activeId])

  const onDialog = useCallback((d: Dialog) => {
    if (d.kind === 'settings') openSettings()
    else setDialog(d)
  }, [openSettings])
  const close = () => setDialog(null)

  const other = active && active.type === 'dm' ? otherMember(active, me.id) : undefined
  const blocked = other ? state.blockedIds.includes(other.id) : false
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
      <div className="nx-root ds-root" data-collapsed={collapsed ? '' : undefined} data-mobile={mobile ? '' : undefined}>
        <AnnouncementBanner />
        <ViewAsBanner />
        <div className="nx-shell">
          {mobile && navOpen && <div className="nx-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />}
          <div className={`nx-nav${mobile ? ' is-drawer' : ''}${navOpen ? ' is-open' : ''}`}>
            <Rail
              tab={tab}
              activeChat={!!active}
              onTab={setTab}
              onDiscover={() => { setDialog({ kind: 'discover' }); setNavOpen(false) }}
              showAdmin={showAdmin}
              adminBadge={can(me, 'review_flags')}
              onAdmin={() => { setDialog({ kind: 'admin' }); setNavOpen(false) }}
              onPick={() => undefined}
            />
            <div className="nx-sidebar" data-collapsed={collapsed ? '' : undefined} inert={collapsed}>
              <NextSidebar me={me} tab={tab} onTab={setTab} onDialog={onDialog} onOpened={() => setNavOpen(false)} />
              <UserBar me={me} onSettings={(t) => openSettings(t)} onNotifs={() => setDialog({ kind: 'notifs' })} />
            </div>
          </div>

          <main className="nx-main">
            <div className="nx-slide" data-slide={slide === 0 ? undefined : slide % 2 ? 'a' : 'b'} data-dir={collapsed ? 'out' : 'in'}>
              <TopBar
                me={me}
                conv={active}
                spectating={!!spectateConv}
                collapsed={collapsed}
                mobile={mobile}
                onMenu={() => setNavOpen(true)}
                onExpand={() => setCollapsed(false)}
                onSearch={() => setDialog({ kind: 'search' })}
                onPinned={() => setDialog({ kind: 'pinned' })}
                onExitSpectate={stopSpectate}
              />
              <div className="nx-pane">
                {active ? (
                  <ChatPane key={active.id} conversationId={active.id} />
                ) : (
                  <WelcomePanel
                    appName={meta.appName}
                    welcomeMessage={meta.welcomeMessage}
                    onNewDm={() => setDialog({ kind: 'newDm' })}
                    onNewGroup={() => setDialog({ kind: 'newGroup' })}
                    onSwitcher={() => setDialog({ kind: 'search' })}
                    onShortcuts={() => undefined}
                  />
                )}
              </div>
              {active && !spectateConv && (
                <ChatDock conv={active} meId={me.id} blocked={blocked} staff={staff} onDialog={onDialog} onPinned={() => setDialog({ kind: 'pinned' })} />
              )}
            </div>
          </main>
        </div>

        {active && !spectateConv && (
          <ChatInfoSheet conv={active} meId={me.id} blocked={blocked} staff={staff} onGroupSettings={() => setDialog({ kind: 'group', conversationId: active.id })} />
        )}
        {settings && <SettingsSheet key={settings.seq} me={me} tab={settings.tab} onClose={() => setSettings(null)} />}
        <NotificationsSheet open={dialog?.kind === 'notifs'} onClose={close} />
        {dialog?.kind === 'pinned' && active && <PinnedSheet conv={active} onClose={close} />}
        {dialog?.kind === 'admin' && (
          <Sheet open onClose={close} title="Admin">
            <Suspense fallback={<p className="nx-muted-text">Loading admin…</p>}>
              <AdminApp me={me} onClose={close} initialUserId={dialog.userId} />
            </Suspense>
          </Sheet>
        )}
        {dialog?.kind === 'newDm' && <NewDmDialog onClose={close} />}
        {dialog?.kind === 'newGroup' && <NewGroupDialog onClose={close} />}
        {dialog?.kind === 'discover' && <DiscoverDialog onClose={close} />}
        {dialog?.kind === 'search' && <SearchModal me={me} onClose={close} />}
        {dialog?.kind === 'saved' && <SavedDialog me={me} onClose={close} />}
        {dialog?.kind === 'announcements' && <AnnouncementsDialog me={me} onClose={close} />}
        {dialog?.kind === 'group' && <GroupSettings conversationId={dialog.conversationId} me={me} onClose={close} />}
        <ProfileLayer />
      </div>
    </ToastProvider>
  )
}
