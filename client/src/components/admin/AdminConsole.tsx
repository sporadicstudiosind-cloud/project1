import { SevereFilterAdmin } from './SevereFilterAdmin'
import { SpamFilterAdmin } from './SpamFilterAdmin' // ---- algo ----
import { KlipyKeyField } from './KlipyKeyField'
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
import { SocialGraphTab } from './graph/SocialGraphTab' // ---- graph ----
import { SystemTab } from './system/SystemTab'
// ---- v4:CLIENT-ADMIN imports ----
import { can } from './access'
import { RolesTab } from './RolesTab'
import { CustomRolesTab } from './CustomRolesTab'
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
  | 'dashboard' | 'analytics' | 'graph'
  | 'users' | 'roles' | 'customRoles' | 'signups'
  | 'moderation' | 'ai' | 'rules'
  | 'conversations' | 'announce' | 'look' | 'media'
  | 'system' | 'audit'

/** Menu groups, in order. Each page has one job; related settings live next to the thing they control. */
export const ADMIN_GROUPS = [
  { id: 'overview', label: 'Overview' },
  { id: 'people', label: 'People' },
  { id: 'safety', label: 'Safety' },
  { id: 'community', label: 'Community' },
  { id: 'system', label: 'System' },
] as const
type GroupId = (typeof ADMIN_GROUPS)[number]['id']
/** Old section keys still work (links, bookmarks, other components). */
const TAB_ALIASES: Record<string, AdminTab> = { settings: 'ai', insights: 'dashboard', invites: 'signups', blocklist: 'rules' }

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
  /** Deep link from a profile card: the user whose drawer the Users section opens once. */
  focusUser: number | null
  consumeFocusUser: () => void
  /** Opens the Users section on this person's drawer (no-op when Users is hidden). */
  openUser: (userId: number) => void
}

interface TabDef {
  key: AdminTab
  label: string
  group: GroupId
  /** One line under the page title saying what it's for. */
  hint?: string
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
const SETTINGS_PAGE = (page: string) => (c: TabContext) => (
  <SettingsTab me={c.me} onDirtyChange={c.setSettingsDirty} openTab={c.openTab} hasTab={c.hasTab} page={page} />
)
const TABS: TabDef[] = [
  // Overview
  {
    key: 'dashboard', label: 'Dashboard', group: 'overview', hint: 'Health at a glance, trends and insights',
    visible: (me) => can(me, 'view_dashboard'),
    render: (c) => (<><DashboardTab onTab={c.openTab} hasTab={c.hasTab} /><div className="admin-page-gap" /><InsightsTab /></>),
  },
  {
    key: 'analytics', label: 'Analytics', group: 'overview', hint: 'In-depth activity for people, chats and the site',
    visible: (me) => can(me, 'view_analytics'),
    render: (c) => <AnalyticsTab me={c.me} focus={c.analyticsFocus} onFocusConsumed={c.consumeAnalyticsFocus} />,
  },
  {
    // ---- graph ---- who interacts with whom (counts only); every view is audit-logged
    key: 'graph', label: 'Social graph', group: 'overview', hint: 'Who interacts with whom: groups, DMs, replies, mentions, reactions',
    visible: (me) => can(me, 'view_user_graph'),
    render: (c) => <SocialGraphTab me={c.me} onOpenUser={c.hasTab('users') ? c.openUser : undefined} />,
  },
  // People
  { key: 'users', label: 'Users', group: 'people', hint: 'Find, edit, suspend or ban accounts', visible: (me) => can(me, 'view_users'), render: (c) => <UsersTab me={c.me} onOpenAnalytics={(id) => c.openAnalytics({ view: 'people', id })} focusUserId={c.focusUser} onFocusUserConsumed={c.consumeFocusUser} /> },
  {
    key: 'roles', label: 'Roles & permissions', group: 'people', hint: 'Who can do what',
    // Owner and admins only: mods never see the permission matrix.
    visible: (me) => (me.role === 'owner' || me.role === 'admin') && can(me, 'view_users'),
    render: (c) => <RolesTab me={c.me} onDirtyChange={c.setSettingsDirty} />,
  },
  {
    key: 'customRoles', label: 'Custom roles', group: 'people', hint: 'Badges, colours, extra powers, perks and profile stats',
    // Managing the catalogue is manage_custom_roles; assigning (assign_custom_roles) happens in the Users drawer and on profile cards.
    visible: (me) => can(me, 'manage_custom_roles'),
    render: (c) => <CustomRolesTab me={c.me} onDirtyChange={c.setSettingsDirty} />,
  },
  {
    key: 'signups', label: 'Sign-ups & invites', group: 'people', hint: 'Who can join, and invite codes',
    visible: (me) => can(me, 'manage_invites'),
    render: (c) => (<>{SETTINGS_PAGE('signups')(c)}<div className="admin-page-gap" /><InvitesTab onTab={c.openTab} /></>),
  },
  // Safety
  { key: 'moderation', label: 'Moderation queue', group: 'safety', hint: 'Flagged and reported messages', count: (c) => c.openFlags, visible: (me) => can(me, 'review_flags'), render: (c) => <ModerationTab onOpenConversation={c.hasTab('conversations') ? c.openConversation : undefined} /> },
  { key: 'ai', label: 'AI moderation', group: 'safety', hint: 'Providers, keys, batching and enforcement', visible: (me) => can(me, 'manage_ai'), render: SETTINGS_PAGE('ai') },
  {
    key: 'rules', label: 'Rules & filters', group: 'safety', hint: 'Blocklist, built-in filter, repeat filter, safety limits, edit history',
    visible: (me) => me.role === 'owner' || can(me, 'manage_blocklist') || can(me, 'manage_settings'),
    // Each part renders only with its permission: the filters and blocklist need manage_blocklist; the Settings page
    // part shows the owner's safety switches and (manage_settings) the @handle switch.
    render: (c) => (<>{can(c.me, 'manage_blocklist') && (<><SevereFilterAdmin me={c.me} /><div className="admin-page-gap" /><SpamFilterAdmin me={c.me} /><div className="admin-page-gap" /></>)}{SETTINGS_PAGE('rules')(c)}{can(c.me, 'manage_blocklist') && (<><div className="admin-page-gap" /><BlocklistTab /></>)}</>),
  },
  // Community
  { key: 'conversations', label: 'Conversations', group: 'community', hint: 'Look up chats and transcripts (logged)', visible: (me) => can(me, 'view_conversations'), render: (c) => <ConversationsTab me={c.me} focusId={c.focusConversation} onFocusConsumed={c.consumeFocus} onOpenUser={c.hasTab('users') ? c.openUser : undefined} /> },
  { key: 'announce', label: 'Announcements', group: 'community', hint: 'Site-wide announcement and maintenance mode', visible: (me) => can(me, 'broadcast') || can(me, 'manage_settings'), render: SETTINGS_PAGE('announce') },
  { key: 'look', label: 'Look & feel', group: 'community', hint: 'Name, colours, themes and custom emoji', visible: (me) => can(me, 'manage_settings'), render: SETTINGS_PAGE('look') },
  {
    key: 'media', label: 'Media', group: 'community', hint: 'GIF search and voice message clean-up',
    visible: (me) => can(me, 'manage_ai') || can(me, 'delete_messages'),
    render: (c) => (<>{can(c.me, 'manage_ai') && <section className="admin-panel settings-section"><KlipyKeyField /></section>}{SETTINGS_PAGE('media')(c)}</>),
  },
  // System
  { key: 'system', label: 'Storage & status', group: 'system', hint: 'Database use, background jobs, services', visible: (me) => can(me, 'view_system'), render: (c) => <SystemTab me={c.me} /> },
  { key: 'audit', label: 'Audit log', group: 'system', hint: 'Every staff action, with reasons', visible: (me) => can(me, 'view_audit'), render: (c) => <AuditTab me={c.me} /> },
]

/** Sections this account may open, in tab-bar order. */
function visibleTabsFor(me: Me): TabDef[] {
  return TABS.filter((t) => !t.visible || t.visible(me))
}

/** True when the account can open at least one section (the sidebar shield only shows then: no empty console). */
export function hasConsoleSections(me: Me): boolean {
  return visibleTabsFor(me).length > 0
}
// ---- end v4:CLIENT-ADMIN ----


interface AdminConsoleProps {
  me: Me
  onClose: () => void
  /** Deep link from a profile card: open the Users section on this person's drawer (when Users is visible). */
  initialUserId?: number
}

/** Full-screen admin console. State-driven (no route); opened from the sidebar shield button. */
export function AdminConsole({ me, onClose, initialUserId }: AdminConsoleProps) {
  // ---- v4:CLIENT-ADMIN ----
  const tabs = visibleTabsFor(me)
  const [tab, setTab] = useState<AdminTab>(() => {
    const visible = visibleTabsFor(me)
    if (initialUserId != null && visible.some((t) => t.key === 'users')) return 'users'
    return visible[0]?.key ?? 'dashboard'
  })
  const [focusUser, setFocusUser] = useState<number | null>(initialUserId ?? null)
  const consumeFocusUser = useCallback(() => setFocusUser(null), [])
  // ---- end v4:CLIENT-ADMIN ----
  const [focusConversation, setFocusConversation] = useState<number | null>(null)
  const [openFlags, setOpenFlags] = useState<number | null>(null)
  const [analyticsFocus, setAnalyticsFocus] = useState<AnalyticsFocus | null>(null)
  // Mirrors of state for handlers that must read the latest value without re-binding.
  const dirtyRef = useRef(false)
  const confirmOpenRef = useRef(false)
  const tabRefs = useRef<Partial<Record<AdminTab, HTMLButtonElement | null>>>({})
  const barRef = useRef<HTMLDivElement>(null)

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
  const openUser = useCallback(
    (userId: number) => {
      void navigate('users', () => setFocusUser(userId))
    },
    [navigate],
  )
  const openAnalytics = useCallback(
    (focus: AnalyticsFocus) => {
      void navigate('analytics', () => setAnalyticsFocus(focus))
    },
    [navigate],
  )
  // ---- v4:CLIENT-ADMIN ----
  const hasTab = useCallback((key: string) => tabKeys.split(',').includes(TAB_ALIASES[key] ?? key), [tabKeys])
  /** Unknown or hidden keys are ignored, so a link to a section this account cannot open is harmless. */
  const openTab = useCallback(
    (key: string) => {
      key = TAB_ALIASES[key] ?? key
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

  /** Arrow keys, Home and End move between tabs (roving focus); focus follows the selection. */
  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % tabs.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length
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
    focusUser,
    consumeFocusUser,
    openUser,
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

      <div className="admin-shell">
        <nav className="admin-sidenav" role="tablist" aria-label="Admin sections" aria-orientation="vertical" ref={barRef}>
          {ADMIN_GROUPS.map((g) => {
            const items = tabs.filter((t) => t.group === g.id)
            if (!items.length) return null
            return (
              <div key={g.id} className="admin-navgroup" role="presentation">
                <div className="admin-navgroup-label" aria-hidden="true">{g.label}</div>
                {items.map((t) => {
                  const index = tabs.indexOf(t)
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
                      <span className="admin-tab-label">{t.label}</span>
                      {count !== null && count > 0 && (
                        <span className="tab-count" aria-label={`${count} open`}>
                          {count > 99 ? '99+' : count}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </nav>

        <div className="admin-body" role="tabpanel" id="admin-panel" aria-labelledby={`admin-tabbtn-${tab}`} tabIndex={-1}>
          {active ? (
            <>
              <header className="admin-page-head">
                <h2 className="admin-page-title">{active.label}</h2>
                {active.hint && <p className="admin-page-hint">{active.hint}</p>}
              </header>
              <ErrorBoundary label={`The ${active.label} page`} resetKey={tab}>
                {active.render(ctx)}
              </ErrorBoundary>
            </>
          ) : (
            <p className="muted-text">No sections are open to your role yet. Ask the owner for the permissions you need.</p>
          )}
        </div>
      </div>
    </div>
  )
}
