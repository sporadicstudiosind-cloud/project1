import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ErrorBoundary } from '../ErrorBoundary'
import { markFlagsSeen, onFlagEvent } from '../../modstate'
import { adminApi } from '../../adminApi'
import { confirmDialog } from '../../ui'
import type { Me } from '../../types'
import '../../admin.css'
import { AuditTab } from './AuditTab'
import { ConversationsTab } from './ConversationsTab'
import { DashboardTab } from './DashboardTab'
import { ModerationTab } from './ModerationTab'
import { SettingsTab } from './SettingsTab'
import { ShieldIcon } from './shared'
import { UsersTab } from './UsersTab'
import { AnalyticsTab, type AnalyticsFocus } from './analytics/AnalyticsTab'
// ---- v4:CLIENT-ADMIN imports ----
import { can } from './access'
import { RolesTab } from './RolesTab'
import { RoleBadge } from '../RoleBadge'
// ---- end v4:CLIENT-ADMIN imports ----
// ---- v3:ADMIN-FEAT tabs ----
import { BlocklistTab } from './BlocklistTab'
import { InsightsTab } from './InsightsTab'
import { InvitesTab } from './InvitesTab'
// ---- end v3:ADMIN-FEAT tabs ----
import { Icon, IconButton } from '../Icon'

/** Core sections. ADMIN-FEAT adds its keys inside the marked block. */
export type AdminTab =
  | 'dashboard'
  | 'users'
  | 'conversations'
  | 'moderation'
  // ---- v4:CLIENT-ADMIN ----
  | 'roles'
  // ---- end v4:CLIENT-ADMIN ----
  | 'settings'
  | 'audit'
  | 'analytics'
  // ---- v3:ADMIN-FEAT tabs ----
  | 'insights'
  | 'blocklist'
  | 'invites'
  // ---- end v3:ADMIN-FEAT tabs ----

interface TabContext {
  me: Me
  /** Switches sections; asks first when Settings has unsaved changes. */
  openTab: (key: string) => void
  openConversation: (conversationId: number) => void
  focusConversation: number | null
  consumeFocus: () => void
  setSettingsDirty: (dirty: boolean) => void
  /** True when a section key is registered in TABS (lets a link fall back to plain text). */
  hasTab: (key: string) => boolean
  openFlags: number | null
  /** Owner analytics: jump to a person's or conversation's analytics page. */
  openAnalytics: (focus: AnalyticsFocus) => void
  analyticsFocus: AnalyticsFocus | null
  consumeAnalyticsFocus: () => void
}

interface TabDef {
  key: AdminTab
  label: string
  /** Optional count shown as a badge on the tab. */
  count?: (ctx: TabContext) => number | null
  /** v4: a tab is listed only when this returns true (default: always). Based on `me.permissions`. */
  visible?: (me: Me) => boolean
  render: (ctx: TabContext) => ReactNode
}

// Section registry: the order here is the order of the tab bar.
// ---- v3:ADMIN-FEAT tabs ----
// Append new sections here, e.g. { key: 'blocklist', label: 'Blocklist', render: () => <BlocklistTab /> },
// ---- end v3:ADMIN-FEAT tabs ----
// ---- v4:CLIENT-ADMIN ----
// Each section lists only when the account holds the matching permission (the owner holds all of them).
const SETTINGS_PERMISSIONS = ['manage_settings', 'manage_ai', 'manage_invites', 'manage_blocklist', 'broadcast']
const TABS: TabDef[] = [
  { key: 'dashboard', label: 'Dashboard', visible: (me) => can(me, 'view_dashboard'), render: (c) => <DashboardTab onTab={c.openTab} /> },
  { key: 'users', label: 'Users', visible: (me) => can(me, 'view_users'), render: (c) => <UsersTab me={c.me} onOpenAnalytics={(id) => c.openAnalytics({ view: 'people', id })} /> },
  {
    key: 'conversations',
    label: 'Conversations',
    visible: (me) => can(me, 'view_conversations'),
    render: (c) => <ConversationsTab me={c.me} focusId={c.focusConversation} onFocusConsumed={c.consumeFocus} />,
  },
  {
    key: 'moderation',
    label: 'Moderation',
    count: (c) => c.openFlags,
    visible: (me) => can(me, 'review_flags'),
    render: (c) => <ModerationTab onOpenConversation={c.openConversation} />,
  },
  // ---- v3:ADMIN-FEAT tabs ----
  { key: 'insights', label: 'Insights', visible: (me) => can(me, 'view_dashboard'), render: () => <InsightsTab /> },
  { key: 'blocklist', label: 'Blocklist', visible: (me) => can(me, 'manage_blocklist'), render: () => <BlocklistTab /> },
  { key: 'invites', label: 'Invites', visible: (me) => can(me, 'manage_invites'), render: (c) => <InvitesTab onTab={c.openTab} /> },
  // ---- end v3:ADMIN-FEAT tabs ----
  {
    key: 'roles',
    label: 'Roles & permissions',
    // Owner and admins only: mods never see the permission matrix.
    visible: (me) => (me.role === 'owner' || me.role === 'admin') && can(me, 'view_users'),
    render: (c) => <RolesTab me={c.me} onDirtyChange={c.setSettingsDirty} />,
  },
  {
    key: 'settings',
    label: 'Settings',
    visible: (me) => me.role === 'owner' || SETTINGS_PERMISSIONS.some((k) => can(me, k)),
    render: (c) => <SettingsTab me={c.me} onDirtyChange={c.setSettingsDirty} openTab={c.openTab} hasTab={c.hasTab} />,
  },
  { key: 'audit', label: 'Audit', visible: (me) => can(me, 'view_audit'), render: (c) => <AuditTab me={c.me} /> },
  // Safety and review statistics. Owner only (the server enforces it too).
  {
    key: 'analytics',
    label: 'Analytics',
    visible: (me) => me.role === 'owner',
    render: (c) => <AnalyticsTab me={c.me} focus={c.analyticsFocus} onFocusConsumed={c.consumeAnalyticsFocus} />,
  },
]

/** Sections this account may open, in tab-bar order. */
function visibleTabsFor(me: Me): TabDef[] {
  return TABS.filter((t) => !t.visible || t.visible(me))
}
// ---- end v4:CLIENT-ADMIN ----

const SCROLL_STEP = 0.7

function ChevronIcon({ direction }: { direction: 'left' | 'right' }) {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={direction === 'left' ? 'm15 6-6 6 6 6' : 'm9 6 6 6-6 6'} />
    </svg>
  )
}

interface AdminConsoleProps {
  me: Me
  onClose: () => void
}

/** Full-screen admin console. State-driven (no route); opened from the sidebar shield button. */
export function AdminConsole({ me, onClose }: AdminConsoleProps) {
  // ---- v4:CLIENT-ADMIN ----
  const tabs = visibleTabsFor(me)
  const [tab, setTab] = useState<AdminTab>(() => visibleTabsFor(me)[0]?.key ?? 'dashboard')
  // ---- end v4:CLIENT-ADMIN ----
  const [focusConversation, setFocusConversation] = useState<number | null>(null)
  const [openFlags, setOpenFlags] = useState<number | null>(null)
  const [analyticsFocus, setAnalyticsFocus] = useState<AnalyticsFocus | null>(null)
  // Mirrors of state for handlers that must read the latest value without re-binding.
  const dirtyRef = useRef(false)
  const confirmOpenRef = useRef(false)
  const tabRefs = useRef<Partial<Record<AdminTab, HTMLButtonElement | null>>>({})
  const barRef = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState({ left: false, right: false })

  // Opening the console clears the shield badge ("new since last opened").
  useEffect(() => {
    markFlagsSeen()
  }, [])

  // Only the guards read this, so a ref is enough (no re-render needed).
  const setSettingsDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty
  }, [])

  // The tab badge shows the open moderation queue, read from the server.
  const refreshOpenFlags = useCallback(() => {
    adminApi
      .stats()
      .then((s) => setOpenFlags(s.openFlags))
      .catch(() => {
        // Keep the last known count; the Moderation tab shows its own errors.
      })
  }, [])
  useEffect(() => {
    refreshOpenFlags()
  }, [tab, refreshOpenFlags])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onFlagEvent(() => {
      clearTimeout(timer)
      timer = setTimeout(refreshOpenFlags, 400)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [refreshOpenFlags])

  /** Asks before discarding unsaved edits (Settings or Roles). Resolves true when it is safe to leave. */
  const confirmDiscardSettings = useCallback(async (): Promise<boolean> => {
    if (!dirtyRef.current) return true
    if (confirmOpenRef.current) return false
    confirmOpenRef.current = true
    try {
      const discard = await confirmDialog({
        title: 'Discard unsaved changes?',
        body: 'Changes on this section have not been saved. Leaving now discards them.',
        confirmLabel: 'Discard changes',
        danger: true,
      })
      if (discard) dirtyRef.current = false
      return discard
    } finally {
      confirmOpenRef.current = false
    }
  }, [])

  // ---- v4:CLIENT-ADMIN ----
  // Losing a permission (e.g. after a role change) moves the console to the first section still open.
  const tabKeys = tabs.map((t) => t.key).join(',')
  useEffect(() => {
    if (!tabs.some((t) => t.key === tab) && tabs[0]) setTab(tabs[0].key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabKeys, tab])

  const navigate = useCallback(
    async (next: AdminTab, after?: () => void): Promise<void> => {
      if (next !== tab && !(await confirmDiscardSettings())) return
      setTab(next)
      after?.()
    },
    [tab, confirmDiscardSettings],
  )
  // ---- end v4:CLIENT-ADMIN ----

  /** Closing the console asks first when Settings has unsaved changes. */
  const requestClose = useCallback(async () => {
    if (confirmOpenRef.current) return
    if (!(await confirmDiscardSettings())) return
    onClose()
  }, [confirmDiscardSettings, onClose])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Escape closes the innermost layer: a drawer, or another dialog on top of the console, handles it.
      if (document.querySelector('.admin-drawer')) return
      const target = e.target instanceof Element ? e.target : null
      const inOtherDialog = target?.closest('[role="dialog"], [role="alertdialog"]') && !target.closest('.admin-overlay')
      if (inOtherDialog) return
      void requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [requestClose])

  const openConversation = useCallback(
    (conversationId: number) => {
      void navigate('conversations', () => setFocusConversation(conversationId))
    },
    [navigate],
  )
  const consumeFocus = useCallback(() => setFocusConversation(null), [])
  const consumeAnalyticsFocus = useCallback(() => setAnalyticsFocus(null), [])
  const openAnalytics = useCallback(
    (focus: AnalyticsFocus) => {
      void navigate('analytics', () => setAnalyticsFocus(focus))
    },
    [navigate],
  )
  // ---- v4:CLIENT-ADMIN ----
  const hasTab = useCallback((key: string) => tabKeys.split(',').includes(key), [tabKeys])
  /** Unknown or hidden keys are ignored, so a link to a section this account cannot open is harmless. */
  const openTab = useCallback(
    (key: string) => {
      const def = tabs.find((t) => t.key === key)
      if (def) void navigate(def.key)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigate, tabKeys],
  )
  // ---- end v4:CLIENT-ADMIN ----

  // Keep the active tab visible on narrow screens.
  useEffect(() => {
    tabRefs.current[tab]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [tab])

  // Overflow affordance: arrows and edge fades appear only while tabs are cut off.
  const updateOverflow = useCallback(() => {
    const el = barRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setOverflow({ left: el.scrollLeft > 2, right: max > 2 && el.scrollLeft < max - 2 })
  }, [])
  useEffect(() => {
    const el = barRef.current
    if (!el) return
    updateOverflow()
    el.addEventListener('scroll', updateOverflow, { passive: true })
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateOverflow) : null
    observer?.observe(el)
    if (!observer) window.addEventListener('resize', updateOverflow)
    return () => {
      el.removeEventListener('scroll', updateOverflow)
      observer?.disconnect()
      window.removeEventListener('resize', updateOverflow)
    }
  }, [updateOverflow])

  const scrollTabs = (direction: -1 | 1) => {
    const el = barRef.current
    if (!el) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: direction * el.clientWidth * SCROLL_STEP, behavior: reduce ? 'auto' : 'smooth' })
  }

  /** Arrow keys, Home and End move between tabs (roving focus); focus follows the selection. */
  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1
    if (e.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = tabs.length - 1
    if (next < 0) return
    e.preventDefault()
    const key = tabs[next].key
    void navigate(key).then(() => tabRefs.current[key]?.focus())
  }

  const ctx: TabContext = {
    me,
    openTab,
    openConversation,
    focusConversation,
    consumeFocus,
    setSettingsDirty,
    hasTab,
    openFlags,
    openAnalytics,
    analyticsFocus,
    consumeAnalyticsFocus,
  }
  const active = tabs.find((t) => t.key === tab) ?? tabs[0]

  return (
    <div className="admin-overlay" role="dialog" aria-modal="true" aria-label="Admin console" data-testid="admin-console">
      <header className="admin-head">
        <div className="admin-title">
          <span className="admin-title-icon">
            <ShieldIcon size={18} />
          </span>
          <div>
            <h2>Admin console</h2>
            <span className="muted-text admin-title-sub">
              Signed in as {me.displayName} <RoleBadge role={me.role} />
            </span>
          </div>
        </div>
        <IconButton label="Close admin console" testid="admin-close" onClick={() => void requestClose()}>
          <Icon name="close" />
        </IconButton>
      </header>

      <div className={`admin-tabs-wrap${overflow.left ? ' fade-left' : ''}${overflow.right ? ' fade-right' : ''}`}>
        <button
          type="button"
          className="admin-tabs-arrow"
          aria-label="Scroll sections left"
          data-testid="admin-tabs-left"
          hidden={!overflow.left}
          onClick={() => scrollTabs(-1)}
        >
          <ChevronIcon direction="left" />
        </button>
        <nav className="admin-tabs" role="tablist" aria-label="Admin sections" ref={barRef}>
          {tabs.map((t, index) => {
            const selected = tab === t.key
            const count = t.count?.(ctx) ?? null
            return (
              <button
                key={t.key}
                ref={(el) => {
                  tabRefs.current[t.key] = el
                }}
                id={`admin-tabbtn-${t.key}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="admin-panel"
                tabIndex={selected ? 0 : -1}
                className={`admin-tab${selected ? ' active' : ''}`}
                data-testid={`admin-tab-${t.key}`}
                onClick={() => void navigate(t.key)}
                onKeyDown={(e) => onTabKeyDown(e, index)}
              >
                {t.label}
                {count !== null && count > 0 && (
                  <span className="tab-count" aria-label={`${count} open`}>
                    {count > 99 ? '99+' : count}
                  </span>
                )}
              </button>
            )
          })}
        </nav>
        <button
          type="button"
          className="admin-tabs-arrow"
          aria-label="Scroll sections right"
          data-testid="admin-tabs-right"
          hidden={!overflow.right}
          onClick={() => scrollTabs(1)}
        >
          <ChevronIcon direction="right" />
        </button>
      </div>

      <div className="admin-body" role="tabpanel" id="admin-panel" aria-labelledby={`admin-tabbtn-${tab}`} tabIndex={-1}>
        {active ? (
          <ErrorBoundary label={`The ${active.label} tab`} resetKey={tab}>
            {active.render(ctx)}
          </ErrorBoundary>
        ) : (
          <p className="muted-text">No sections are open to your role yet. Ask the owner for the permissions you need.</p>
        )}
      </div>
    </div>
  )
}
