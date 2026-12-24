import { NotificationCenter } from './NotificationCenter'
import { useAnnounceUnread } from '../announce' // ---- announcements ----
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { convTitle, nameIn, sortConversations, tabMatches, type SidebarTab } from '../conv'
import { useAppState } from '../hooks'
import { actions } from '../actions'
import type { Conversation, Dialog, Me } from '../types'
import { EmptyState, Kbd, Menu } from '../ui'
import { setSidebarCollapsed } from '../sidebarCollapse'
import { AdminButton } from './admin/AdminButton'
import { hasConsoleSections } from './admin/AdminConsole'
import { useFlip } from '../motion/useFlip'
import { ConversationRow } from './sidebar/ConversationRow'
import { FolderTabs } from './sidebar/FolderTabs'
import { MeCard } from './sidebar/MeCard'
import { GeneralRow, ShowGeneralLink } from './sidebar/GeneralRow'
import { readStoredTab, storeTab } from './sidebar/sidebarPrefs'
import { Icon, IconButton } from './Icon'
import { FIcon } from './featureIcons'
import './features.css'
import './sidebar/sidebar.css'
import './announce/announce.css' // ---- announcements ----
import '../features2.css'
// ---- v4:CLIENT-ADMIN imports ----
import { can } from './admin/access'
// ---- end v4:CLIENT-ADMIN imports ----

interface SidebarProps {
  me: Me
  onDialog: (dialog: Dialog) => void
}

const EMPTY_TAB_TEXT: Record<SidebarTab, string> = {
  all: 'No conversations yet.',
  unread: 'No unread conversations.',
  dms: 'No direct messages yet.',
  groups: 'No group chats yet.',
}

export function Sidebar({ me, onDialog }: SidebarProps) {
  const state = useAppState()
  const announceUnread = useAnnounceUnread(me.id) // ---- announcements ----
  const [filter, setFilter] = useState('')
  const [headMenu, setHeadMenu] = useState<{ kind: 'new' | 'more'; el: HTMLElement } | null>(null)
  const [tab, setTab] = useState<SidebarTab>(readStoredTab)
  const [showArchived, setShowArchived] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const everything = useMemo(() => Object.values(state.conversations), [state.conversations])
  // The global suggestion box is pinned below the list, never part of the sorted list or the folder counts.
  const box = everything.find((c) => c.globalKind === 'suggestions')
  // #general sits right below it; hiding it is the per-user "archived" flag (it returns when they are @mentioned).
  const general = everything.find((c) => c.globalKind === 'general')
  const all = useMemo(() => sortConversations(everything.filter((c) => !c.isGlobal)), [everything])
  const q = filter.trim().toLowerCase()
  const mentioned = (c: Conversation) => !!state.mentioned[c.id]
  const matchesQuery = (c: Conversation) => !q || convTitle(c, me.id).toLowerCase().includes(q)
  const inTab = (c: Conversation) => tabMatches(c, tab, mentioned(c))

  // Counts for the folder tabs, over live (not archived) conversations.
  const live = all.filter((c) => !c.archived)
  const counts: Record<SidebarTab, number> = {
    all: live.length,
    unread: live.filter((c) => tabMatches(c, 'unread', mentioned(c))).length,
    dms: live.filter((c) => c.type === 'dm').length,
    groups: live.filter((c) => c.type === 'group').length,
  }

  // Pinned chats float to the top; archived chats sit behind the "Archived (n)" toggle.
  const regular = all.filter((c) => !c.archived && matchesQuery(c) && inTab(c))
  const visible = [...regular.filter((c) => c.pinned), ...regular.filter((c) => !c.pinned)]
  const archivedCount = all.filter((c) => c.archived).length

  // Marks every live conversation with unread messages as read, up to its newest message.
  const staffRooms = everything.filter((c) => c.globalKind === 'court' || c.globalKind === 'mods')
  const globals = [...(box ? [box] : []), ...(general && !general.archived ? [general] : []), ...staffRooms]
  const unreadTotal = [...live, ...globals].reduce((n, c) => n + (c.unreadCount > 0 ? 1 : 0), 0)
  const markAllRead = () => {
    for (const c of [...live, ...globals]) {
      if (c.unreadCount > 0 && c.lastMessage) actions.markRead(c.id, c.lastMessage.id)
    }
  }
  const archivedRows = showArchived ? all.filter((c) => c.archived && matchesQuery(c) && inTab(c)) : []

  const selectTab = (t: SidebarTab) => {
    setTab(t)
    storeTab(t)
  }

  // "/" focuses the filter from anywhere, unless the user is typing or a dialog is open.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      e.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const rowItems = () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('.conv-item-main') ?? [])

  // Up/Down/Home/End move between rows; Enter and Space already activate the focused button.
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target instanceof HTMLElement) || !e.target.classList.contains('conv-item-main')) return
    const items = rowItems()
    const i = items.indexOf(e.target as HTMLButtonElement)
    let next = -1
    if (e.key === 'ArrowDown') next = Math.min(items.length - 1, i + 1)
    else if (e.key === 'ArrowUp') next = Math.max(0, i - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    if (next < 0 || i < 0) return
    e.preventDefault()
    items[next]?.focus()
  }

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && filter) {
      e.preventDefault()
      setFilter('')
    } else if (e.key === 'ArrowDown') {
      const first = rowItems()[0]
      if (first) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  const typingFor = (c: Conversation) =>
    Object.entries(state.typing[c.id] ?? {})
      .map(([uid, t]) => nameIn(c, Number(uid), t.displayName))
      .filter(Boolean)

  const row = (c: Conversation) => (
    <li key={c.id} className="conv-li">
      <ConversationRow
        conv={c}
        meId={me.id}
        active={c.id === state.activeId}
        mentioned={mentioned(c)}
        typingNames={typingFor(c)}
      />
    </li>
  )

  // Rows glide to their new place when the order changes (pins, new messages moving a row to the top).
  useFlip(listRef, '.conv-li', [...visible, ...archivedRows].map((c) => c.id).join(','))

  const emptyText = all.length === 0 ? EMPTY_TAB_TEXT.all : q ? `No conversations match "${filter.trim()}".` : EMPTY_TAB_TEXT[tab]

  return (
    <aside className="sidebar" aria-label="Conversations">
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span>SillyChat</span>
        </div>
        <div className="head-actions">
          {hasConsoleSections(me) && <AdminButton showBadge={can(me, 'review_flags')} onClick={() => onDialog({ kind: 'admin' })} />}
          <NotificationCenter />
          <AnnouncementsButton unread={announceUnread} onClick={() => onDialog({ kind: 'announcements' })} />
          <IconButton label="New chat" testid="new-menu" onClick={(e) => setHeadMenu({ kind: 'new', el: e.currentTarget })}>
            <Icon name="plus" />
          </IconButton>
          <IconButton label="Settings" testid="settings-button" onClick={() => onDialog({ kind: 'settings' })}>
            <Icon name="sliders" />
          </IconButton>
          <IconButton label="More" testid="more-menu" onClick={(e) => setHeadMenu({ kind: 'more', el: e.currentTarget })}>
            <Icon name="more-horizontal" />
          </IconButton>
          <IconButton label="Hide sidebar (Ctrl+B)" testid="sidebar-collapse" onClick={() => setSidebarCollapsed(true)}>
            <Icon name="back" />
          </IconButton>
          {headMenu && (
            <Menu
              anchor={headMenu.el}
              onClose={() => setHeadMenu(null)}
              label={headMenu.kind === 'new' ? 'New chat' : 'More'}
              items={headMenu.kind === 'new' ? [
                { label: 'New direct message', icon: 'chat', testid: 'new-dm-button', onSelect: () => onDialog({ kind: 'newDm' }) },
                { label: 'New group', icon: 'users', testid: 'new-group-button', onSelect: () => onDialog({ kind: 'newGroup' }) },
              ] : [
                { label: 'Search messages', icon: 'search', testid: 'search-button', onSelect: () => onDialog({ kind: 'search' }) },
                { label: 'Saved messages', icon: 'bookmark', testid: 'saved-button', onSelect: () => onDialog({ kind: 'saved' }) },
                { label: 'Discover people', icon: 'sparkles', testid: 'discover-button', onSelect: () => onDialog({ kind: 'discover' }) },
                { separator: true },
                { label: unreadTotal > 0 ? `Mark all as read (${unreadTotal})` : 'Mark all as read', icon: 'check', testid: 'mark-all-read', disabled: unreadTotal === 0, onSelect: markAllRead },
              ]}
            />
          )}
        </div>
      </div>

      <div className="sidebar-filter" role="search">
        <Icon name="search" size={16} />
        <input
          ref={inputRef}
          type="search"
          placeholder="Filter conversations"
          aria-label="Filter conversations"
          data-testid="sidebar-filter-input"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={onFilterKey}
        />
        {filter ? (
          <button
            type="button"
            className="sidebar-filter-clear"
            aria-label="Clear filter"
            data-testid="sidebar-filter-clear"
            onClick={() => {
              setFilter('')
              inputRef.current?.focus()
            }}
          >
            <Icon name="close" size={14} />
          </button>
        ) : (
          <span className="sidebar-filter-hint" aria-hidden="true">
            <Kbd>/</Kbd>
          </span>
        )}
      </div>

      <FolderTabs tab={tab} counts={counts} onChange={selectTab} />

      <div className="conv-list" ref={listRef} onKeyDown={onListKey}>
        {visible.length > 0 && (
          <ul className="conv-ul" aria-label="Conversations">
            {visible.map(row)}
          </ul>
        )}
        {visible.length === 0 && archivedRows.length === 0 && (
          <EmptyState
            title={all.length === 0 ? 'Start a conversation' : 'Nothing to show'}
            body={emptyText}
            action={
              all.length === 0 ? (
                <button type="button" className="btn primary small" onClick={() => onDialog({ kind: 'newDm' })}>
                  New direct message
                </button>
              ) : undefined
            }
          />
        )}
        {archivedCount > 0 && (
          <button
            type="button"
            className="archived-toggle"
            data-testid="archived-toggle"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            <FIcon name="chevron" size={14} />
            Archived ({archivedCount})
          </button>
        )}
        {archivedRows.length > 0 && (
          <ul className="conv-ul" aria-label="Archived conversations">
            {archivedRows.map(row)}
          </ul>
        )}
        {box && (
          <button
            type="button"
            className={`suggestion-box-row${box.id === state.activeId ? ' active' : ''}`}
            data-testid="suggestion-box"
            aria-current={box.id === state.activeId ? 'true' : undefined}
            aria-label={`Suggestion box${box.unreadCount > 0 ? `, ${box.unreadCount} unread` : ''}`}
            onClick={() => void actions.openConversation(box.id)}
          >
            <span className="sb-icon" aria-hidden="true">💡</span>
            <span className="sb-label">Suggestion box</span>
            {box.unreadCount > 0 && (
              <span className="unread-badge" data-testid="suggestion-box-unread" aria-hidden="true">
                {box.unreadCount > 99 ? '99+' : box.unreadCount}
              </span>
            )}
          </button>
        )}
        {general && !general.archived && <GeneralRow conv={general} active={general.id === state.activeId} />}
        {general?.archived && <ShowGeneralLink conv={general} />}
        {staffRooms.map((c) => (
          <button key={c.id} type="button" className={`suggestion-box-row${c.id === state.activeId ? ' active' : ''}`} data-testid={`staff-channel-${c.globalKind}`} aria-current={c.id === state.activeId ? 'true' : undefined} onClick={() => void actions.openConversation(c.id)}>
            <span className="sb-icon" aria-hidden="true">#</span>
            <span className="sb-label">{c.name}</span>
            {c.unreadCount > 0 && <span className="unread-badge" aria-label={`${c.unreadCount} unread`}>{c.unreadCount > 99 ? '99+' : c.unreadCount}</span>}
          </button>
        ))}
      </div>


      <MeCard me={me} onOpenSettings={() => onDialog({ kind: 'settings' })} />
    </aside>
  )
}

/** Megaphone: opens the Announcements panel. The dot shows while there is one the viewer has not opened the feed for. */
function AnnouncementsButton({ unread, onClick }: { unread: boolean; onClick: () => void }) {
  return (
    <IconButton
      label={unread ? 'Announcements (new)' : 'Announcements'}
      testid="announcements-button"
      className="announce-btn"
      onClick={onClick}
    >
      <span className="announce-glyph" aria-hidden="true">📣</span>
      {unread && <span className="announce-dot" data-testid="announcements-unread" aria-hidden="true" />}
    </IconButton>
  )
}
