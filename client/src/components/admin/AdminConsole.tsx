import { SevereFilterAdmin } from './SevereFilterAdmin'
import { SpamFilterAdmin } from './SpamFilterAdmin' // ---- algo ----
import { KlipyKeyField } from './KlipyKeyField'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ErrorBoundary } from '../ErrorBoundary'
import { markFlagsSeen, onFlagEvent } from '../../modstate'
import { queueApi } from './queue/api'
import { QuickSearch } from './QuickSearch'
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
import { AnnouncementsAdmin } from '../announce/AnnouncementsAdmin' // ---- announcements ----

/** Core sections. ADMIN-FEAT adds its keys inside the marked block. */
export type AdminTab =
  | 'moderation' | 'users' | 'conversations' | 'audit'
  | 'dashboard' | 'analytics' | 'graph'
  | 'rules' | 'ai' | 'roles' | 'customRoles' | 'signups' | 'announce' | 'look' | 'safety'
  | 'system'

/**
 * Menu groups, in order. "Moderate" holds the daily jobs (queue first), "Insights" the read-only views, "Settings"
 * everything that configures the site. Each page has one job; related settings sit together in titled cards.
 */
export const ADMIN_GROUPS = [
  { id: 'moderate', label: 'Moderate' },
  { id: 'insights', label: 'Insights' },
  { id: 'settings', label: 'Settings' },
] as const
type GroupId = (typeof ADMIN_GROUPS)[number]['id']
/** Old section keys still work (links, bookmarks, other components). */
const TAB_ALIASES: Record<string, AdminTab> = {
  settings: 'ai', insights: 'dashboard', invites: 'signups', blocklist: 'rules', media: 'look', queue: 'moderation', flags: 'moderation',
}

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

// Section registry: the order here is the order of the menu, and the first visible one opens by default (the mod
// queue for anyone with review_flags).
// ---- v4:CLIENT-ADMIN ----
// Each section lists only when the account holds the matching permission (the owner holds all of them); inside a
// section, each card renders only with its own permission.
const SETTINGS_PAGE = (page: string) => (c: TabContext) => (
  <SettingsTab me={c.me} onDirtyChange={c.setSettingsDirty} openTab={c.openTab} hasTab={c.hasTab} page={page} />
)
const gap = <div className="admin-page-gap" />
const TABS: TabDef[] = [
  // Moderate: the daily jobs
  {
    key: 'moderation', label: 'Mod queue', group: 'moderate', hint: 'Reports, AI, word-filter and image flags, and held names: everything waiting for staff',
    count: (c) => c.openFlags, visible: (me) => can(me, 'review_flags'),
    render: (c) => <ModerationTab me={c.me} onOpenConversation={c.hasTab('conversations') ? c.openConversation : undefined} onOpenUser={c.hasTab('users') ? c.openUser : undefined} />,
  },
  { key: 'users', label: 'Users', group: 'moderate', hint: 'Find someone, then warn, suspend, ban, lock their name or edit them', visible: (me) => can(me, 'view_users'), render: (c) => <UsersTab me={c.me} onOpenAnalytics={(id) => c.openAnalytics({ view: 'people', id })} focusUserId={c.focusUser} onFocusUserConsumed={c.consumeFocusUser} /> },
  { key: 'conversations', label: 'Chats', group: 'moderate', hint: 'Look up any chat, read its transcript or spectate it live (every view is logged)', visible: (me) => can(me, 'view_conversations'), render: (c) => <ConversationsTab me={c.me} focusId={c.focusConversation} onFocusConsumed={c.consumeFocus} onOpenUser={c.hasTab('users') ? c.openUser : undefined} /> },
  { key: 'audit', label: 'Audit log', group: 'moderate', hint: 'Every staff action, with reasons', visible: (me) => can(me, 'view_audit'), render: (c) => <AuditTab me={c.me} /> },
  // Insights
  {
    key: 'dashboard', label: 'Dashboard', group: 'insights', hint: 'Health at a glance, trends and insights',
    visible: (me) => can(me, 'view_dashboard'),
    render: (c) => (<><DashboardTab onTab={c.openTab} hasTab={c.hasTab} />{gap}<InsightsTab /></>),
  },
  {
    key: 'analytics', label: 'Analytics', group: 'insights', hint: 'In-depth activity for people, chats and the site',
    visible: (me) => can(me, 'view_analytics'),
    render: (c) => <AnalyticsTab me={c.me} focus={c.analyticsFocus} onFocusConsumed={c.consumeAnalyticsFocus} />,
  },
  {
    // ---- graph ---- who interacts with whom (counts only); every view is audit-logged
    key: 'graph', label: 'Social graph', group: 'insights', hint: 'Who interacts with whom: groups, DMs, replies, mentions, reactions',
    visible: (me) => can(me, 'view_user_graph'),
    render: (c) => <SocialGraphTab me={c.me} onOpenUser={c.hasTab('users') ? c.openUser : undefined} />,
  },
  // Settings
  {
    key: 'rules', label: 'Filters & strikes', group: 'settings', hint: 'Strikes and automatic penalties, word filters, blocklist, @handle changes',
    visible: (me) => can(me, 'manage_blocklist') || can(me, 'manage_settings'),
    // Each card renders only with its permission: strikes and @handles need manage_settings, the filters and the blocklist
    // manage_blocklist.
    render: (c) => (<>{SETTINGS_PAGE('rules')(c)}{can(c.me, 'manage_blocklist') && (<>{gap}<SevereFilterAdmin me={c.me} />{gap}<SpamFilterAdmin me={c.me} />{gap}<BlocklistTab /></>)}</>),
  },
  { key: 'ai', label: 'AI moderation', group: 'settings', hint: 'Providers, keys, batching, scan mode and image scanning', visible: (me) => can(me, 'manage_ai'), render: SETTINGS_PAGE('ai') },
  {
    key: 'roles', label: 'Roles & permissions', group: 'settings', hint: 'Who can do what',
    // Owner and admins only: mods never see the permission matrix.
    visible: (me) => (me.role === 'owner' || me.role === 'admin') && can(me, 'view_users'),
    render: (c) => <RolesTab me={c.me} onDirtyChange={c.setSettingsDirty} />,
  },
  {
    key: 'customRoles', label: 'Custom roles', group: 'settings', hint: 'Badges, colours, extra powers, perks and profile stats',
    // Managing the catalogue is manage_custom_roles; assigning (assign_custom_roles) happens in the Users drawer and on profile cards.
    visible: (me) => can(me, 'manage_custom_roles'),
    render: (c) => <CustomRolesTab me={c.me} onDirtyChange={c.setSettingsDirty} />,
  },
  {
    key: 'signups', label: 'Sign-ups & invites', group: 'settings', hint: 'Who can join, and invite codes',
    visible: (me) => can(me, 'manage_invites'),
    render: (c) => (<>{SETTINGS_PAGE('signups')(c)}{gap}<InvitesTab onTab={c.openTab} /></>),
  },
  // ---- announcements ---- posting, the login notice and recent posts need broadcast; the banner text and schedule need manage_settings.
  { key: 'announce', label: 'Announcements', group: 'settings', hint: 'Post announcements, the login-page notice and the site banner', visible: (me) => can(me, 'broadcast') || can(me, 'manage_settings'), render: (c) => (<>{can(c.me, 'broadcast') && <AnnouncementsAdmin />}{can(c.me, 'manage_settings') && (<>{can(c.me, 'broadcast') && gap}{SETTINGS_PAGE('announce')(c)}</>)}</>) },
  {
    key: 'look', label: 'Appearance & media', group: 'settings', hint: 'Name, colours, themes, custom emoji, GIF search and voice message clean-up',
    visible: (me) => can(me, 'manage_settings') || can(me, 'manage_ai') || can(me, 'delete_messages'),
    render: (c) => (<>{SETTINGS_PAGE('look')(c)}{can(c.me, 'manage_ai') && (<>{gap}<section className="admin-panel settings-section"><KlipyKeyField /></section></>)}</>),
  },
  { key: 'safety', label: 'Staff guardrails', group: 'settings', hint: 'Owner only: limits on what staff can do, and edit-history visibility', visible: (me) => me.role === 'owner', render: SETTINGS_PAGE('safety') },
  { key: 'system', label: 'Storage & status', group: 'settings', hint: 'Database use, background jobs, services', visible: (me) => can(me, 'view_system'), render: (c) => <SystemTab me={c.me} /> },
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
    // The queue's own count needs only review_flags (the dashboard stats need view_dashboard).
    if (!can(me, 'review_flags')) return
    queueApi
      .count()
      .then((r) => setOpenFlags(r.open))
      .catch(() => {
        // Keep the last known count; the Moderation tab shows its own errors.
      })
  // eslint-disable-next-line react-hooks/exhaustive-deps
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
        <QuickSearch me={me} onOpenUser={hasTab('users') ? openUser : undefined} onOpenConversation={hasTab('conversations') ? openConversation : undefined} />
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
