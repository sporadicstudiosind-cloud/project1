import { openWatchPicker } from './WatchPicker'
import { can } from '../../components/admin/access'
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactElement } from 'react'
import { actions } from '../../actions'
import { errorMessage } from '../../api'
import { convAvatar, convTitle, nameIn, otherMember, presenceState, previewParts, sortConversations, tabMatches, NOTIFY_LABEL, notifyLevel, SIDEBAR_TABS, type SidebarTab } from '../../conv'
import { useDraft } from '../../drafts'
import { setConversationPrefs } from '../../featureActions'
import { formatListTime } from '../../format'
import { useAppState } from '../../hooks'
import { useAnnounceUnread } from '../../announce'
import { useFlip } from '../../motion/useFlip'
import { storeTab } from '../../components/sidebar/sidebarPrefs'
import { UserLink } from '../../components/UserLink'
import { useLongPress } from '../../components/chat/MessageMenu'
import type { Conversation, Dialog, Me } from '../../types'
import { toast } from '../../ui'
import { Avatar, Badge, Icon, IconButton } from '../../ds'
import { ConvMenuFloat } from './convActions'
import { FloatMenu, type Anchor, type MenuItemDef } from './FloatMenu'
import { setCollapsed, setPinOrder, usePinOrder } from './hooks'
import { openBringGroup } from './BringGroup'
import { usePwaInstall } from '../../pwa'
import { BellOffGlyph, BookmarkGlyph, BulbGlyph, GavelGlyph, GripGlyph, LinkGlyph, MegaphoneGlyph } from './icons'
import { Logo } from '../screens/Logo'
import { promptDialog, confirmDialog } from '../../ui/dialog'
import { createFolder, deleteFolder, moveFolder, renameFolder, toggleFolder, useFolders, type ChatFolder } from './folders'

const TAB_LABEL: Record<SidebarTab, string> = { all: 'All', unread: 'Unread', dms: 'DMs', groups: 'Groups' }
const EMPTY_TAB_TEXT: Record<SidebarTab, string> = {
  all: 'No conversations yet. Say hi to someone!',
  unread: 'Nothing unread. Suspiciously tidy.',
  dms: 'No direct messages yet.',
  groups: 'No group chats yet.',
}

function typingLabel(conv: Conversation, names: string[]): string {
  if (conv.type === 'dm' || names.length === 0) return 'typing…'
  if (names.length === 1) return `${names[0]} is typing…`
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`
  return 'Several people are typing…'
}

interface RowProps {
  conv: Conversation
  me: Me
  active: boolean
  mentioned: boolean
  typingNames: string[]
  blocked: boolean
  staff: boolean
  draggable: boolean
  dragging: boolean
  onDragStart: () => void
  onDragOverRow: (e: DragEvent) => void
  onDrop: () => void
  onDragEnd: () => void
  onMove?: (dir: -1 | 1) => void
  folderItems: MenuItemDef[]
  onOpen: () => void
}

/** One conversation. The main button opens the chat; the "..." button is a sibling control. */
function Row({ conv, me, active, mentioned, typingNames, blocked, staff, draggable, dragging, onDragStart, onDragOverRow, onDrop, onDragEnd, onMove, folderItems, onOpen }: RowProps) {
  const [menu, setMenu] = useState<Anchor | null>(null)
  const mainRef = useRef<HTMLButtonElement>(null)
  const hold = useLongPress((x, y) => setMenu({ x, y }), 420, true)
  const title = convTitle(conv, me.id)
  const avatar = convAvatar(conv, me.id)
  const other = conv.type === 'dm' ? otherMember(conv, me.id) : undefined
  const draft = useDraft(conv.id).replace(/\s+/g, ' ').trim()
  const level = notifyLevel(conv)
  const typing = typingNames.length > 0
  const showDraft = !!draft && !active && !typing
  const parts = previewParts(conv, me.id)
  const status = other ? (presenceState(other) as 'online' | 'away' | 'dnd' | 'offline') : undefined

  const label = [
    title,
    conv.pinned ? 'pinned' : '',
    conv.unreadCount > 0 ? `${conv.unreadCount} unread` : '',
    mentioned ? 'mentioned you' : '',
    level !== 'all' ? NOTIFY_LABEL[level].toLowerCase() : '',
    typing ? typingLabel(conv, typingNames) : showDraft ? `draft: ${draft}` : `${parts.who ? parts.who + ': ' : ''}${parts.text}`,
  ].filter(Boolean).join('. ')

  const open = () => { onOpen(); void actions.openConversation(conv.id) }
  const extra: MenuItemDef[] = onMove ? [
    { id: 'up', label: 'Move up', icon: <Icon name="chevron-down" size={16} style={{ transform: 'rotate(180deg)' }} />, testid: 'conv-move-up', onSelect: () => onMove(-1) },
    { id: 'down', label: 'Move down', icon: <Icon name="chevron-down" size={16} />, testid: 'conv-move-down', onSelect: () => onMove(1) },
  ] : []
  extra.push(...folderItems)

  return (
    <li
      className={`nx-row-li${dragging ? ' is-dragging' : ''}`}
      draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(conv.id)); onDragStart() }}
      onDragOver={onDragOverRow}
      onDrop={(e) => { e.preventDefault(); onDrop() }}
      onDragEnd={onDragEnd}
    >
      <div
        className={`nx-row${active ? ' is-active' : ''}${level === 'none' ? ' is-muted' : ''}${conv.unreadCount > 0 ? ' has-unread' : ''}`}
        data-testid="conversation-item"
        data-conversation-id={conv.id}
        {...hold}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }) }}
      >
        {draggable && <span className="nx-grip" aria-hidden="true"><GripGlyph size={14} /></span>}
        <button
          ref={mainRef}
          type="button"
          className="nx-row-main"
          aria-current={active ? 'true' : undefined}
          aria-label={label}
          onClick={open}
          onKeyDown={(e) => {
            if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); if (mainRef.current) setMenu(mainRef.current) }
            else if (onMove && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); onMove(e.key === 'ArrowUp' ? -1 : 1) }
          }}
        >
          <span className="nx-row-avatar">
            {other ? (
              <UserLink userId={other.id} name={other.displayName} variant="avatar" as="span" testid="conv-avatar-profile">
                <Avatar name={avatar.name} src={avatar.url ?? undefined} size="md" status={status} color={avatar.color} />
              </UserLink>
            ) : (
              <Avatar name={avatar.name} src={avatar.url ?? undefined} size="md" color={avatar.color} />
            )}
          </span>
          <span className="nx-row-body">
            <span className="nx-row-top">
              {conv.pinned && <span className="nx-pinmark" aria-hidden="true"><Icon name="pin" size={12} /></span>}
              <span className="nx-row-title">{title}</span>
              {conv.lastMessage && <span className="nx-row-time">{formatListTime(conv.lastMessage.createdAt)}</span>}
            </span>
            <span className="nx-row-bottom">
              {typing ? (
                <span className="nx-preview nx-typing" data-testid="conv-typing">
                  {typingLabel(conv, typingNames)}
                  <span className="nx-dots" aria-hidden="true"><i /><i /><i /></span>
                </span>
              ) : showDraft ? (
                <span className="nx-preview"><span className="nx-draft">Draft:</span> {draft}</span>
              ) : (
                <span className={`nx-preview kind-${parts.kind}`}>{parts.who && <span className="nx-who">{parts.who}: </span>}{parts.text}</span>
              )}
              {conv.readOnly && <span className="nx-muted" title="Read-only" aria-label="Read-only"><Icon name="lock" size={13} /></span>}
              {level !== 'all' && <span className="nx-muted" title={NOTIFY_LABEL[level]} aria-hidden="true"><BellOffGlyph size={13} /></span>}
              {mentioned && <span data-testid="mention-badge" title="You were mentioned" aria-hidden="true"><Badge kind="mention">@</Badge></span>}
              {conv.unreadCount > 0 && <span key={`n${conv.unreadCount}`} data-testid="unread-badge" aria-hidden="true"><Badge kind="unread" sparkle>{conv.unreadCount}</Badge></span>}
            </span>
          </span>
        </button>
        {!conv.isGlobal && (
          <IconButton
            label={conv.pinned ? 'Unpin' : 'Pin to top'}
            size="sm"
            className={`nx-row-pin${conv.pinned ? ' is-on' : ''}`}
            data-testid="conv-quick-pin"
            aria-pressed={conv.pinned}
            onClick={(e) => { e.stopPropagation(); void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch((err) => toast.error(errorMessage(err))) }}
          >
            <Icon name="pin" size={15} />
          </IconButton>
        )}
        <IconButton
          label="Conversation options"
          size="sm"
          className="nx-row-menu"
          data-testid="conv-menu"
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          onClick={(e) => { e.stopPropagation(); const el = e.currentTarget; setMenu((m) => (m ? null : el)) }}
        >
          <Icon name="more" size={16} />
        </IconButton>
      </div>
      {menu && (
        <ConvMenuFloat anchor={menu} onClose={() => { setMenu(null); mainRef.current?.focus() }} conv={conv} meId={me.id} blocked={blocked} staff={staff} variant="row" extra={extra} />
      )}
    </li>
  )
}

/** A category header (tap to fold) and its chats. Drop a chat on the header to file it here. */
function FolderBlock({ folder, rows, first, last, dropping, dropProps, render, filtering }: {
  folder: ChatFolder; rows: Conversation[]; first: boolean; last: boolean; dropping: boolean; filtering: boolean
  dropProps: { onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void }
  render: (c: Conversation) => ReactElement
}) {
  const [menu, setMenu] = useState<Anchor | null>(null)
  if (filtering && rows.length === 0) return null
  const unread = rows.reduce((n, c) => n + (c.unreadCount > 0 ? 1 : 0), 0)
  const open = !folder.collapsed || filtering
  const fail = (err: unknown) => toast.error(errorMessage(err))
  const items: MenuItemDef[] = [
    { id: 'rename', label: 'Rename', icon: <Icon name="edit" size={16} />, testid: 'folder-rename', onSelect: () => void (async () => {
      const name = (await promptDialog({ title: 'Rename category', label: 'Category name', initial: folder.name, maxLength: 32, testid: 'folder-name-input' }))?.trim()
      if (name && name !== folder.name) await renameFolder(folder.id, name).catch(fail)
    })() },
    { id: 'up', label: 'Move up', icon: <Icon name="chevron-down" size={16} style={{ transform: 'rotate(180deg)' }} />, testid: 'folder-up', hidden: first, onSelect: () => moveFolder(folder.id, -1) },
    { id: 'down', label: 'Move down', icon: <Icon name="chevron-down" size={16} />, testid: 'folder-down', hidden: last, onSelect: () => moveFolder(folder.id, 1) },
    { id: 's', label: '', separator: true },
    { id: 'del', label: 'Delete category', icon: <Icon name="trash" size={16} />, danger: true, testid: 'folder-delete', onSelect: () => void (async () => {
      if (await confirmDialog({ title: `Delete "${folder.name}"?`, body: 'Its chats go back to your main list. Nothing else is deleted.', confirmLabel: 'Delete', danger: true })) await deleteFolder(folder.id).catch(fail)
    })() },
  ]
  return (
    <div className={`nx-folder${dropping ? ' is-drop' : ''}`} data-testid="folder" data-folder-id={folder.id}>
      <div className="nx-folder-head" {...dropProps}>
        <button type="button" className="nx-folder-toggle" aria-expanded={open} data-testid="folder-toggle" onClick={() => toggleFolder(folder.id)}>
          <Icon name="chevron-right" size={13} style={{ transform: open ? 'rotate(90deg)' : undefined }} />
          <span className="nx-folder-name">{folder.name}</span>
          <span className="nx-folder-n">{rows.length}</span>
          {!open && unread > 0 && <span className="nx-folder-dot" aria-label={`${unread} unread`} />}
        </button>
        <IconButton label={`${folder.name} options`} size="sm" className="nx-folder-menu" data-testid="folder-menu" onClick={(e) => { const el = e.currentTarget; setMenu((m) => (m ? null : el)) }}>
          <Icon name="more" size={15} />
        </IconButton>
        {menu && <FloatMenu anchor={menu} label={`${folder.name} options`} items={items} onClose={() => setMenu(null)} />}
      </div>
      {open && rows.length > 0 && <ul className="nx-ul" aria-label={folder.name}>{rows.map(render)}</ul>}
      {open && rows.length === 0 && <div className="nx-folder-empty">Drag chats here, or use a chat's ⋯ menu.</div>}
    </div>
  )
}

interface SidebarProps {
  me: Me
  tab: SidebarTab
  onTab: (t: SidebarTab) => void
  onDialog: (d: Dialog) => void
  onOpened: () => void
  onHome: () => void
  homeActive: boolean
  showAdmin: boolean
  adminCount: number
  onAdmin: () => void
  /** Phones: this is the whole Chats page, not a side panel. */
  phone?: boolean
}

const coarsePointer = () => typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches

export function NextSidebar({ me, tab, onTab, onDialog, onOpened, onHome, homeActive, showAdmin, adminCount, onAdmin, phone = false }: SidebarProps) {
  const state = useAppState()
  const pinOrder = usePinOrder()
  const announceUnread = useAnnounceUnread(me.id)
  const install = usePwaInstall()
  const [filter, setFilter] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [menu, setMenu] = useState<{ kind: 'new' | 'more'; el: HTMLElement } | null>(null)
  const [dragId, setDragId] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const staff = me.role === 'owner' || me.role === 'admin'

  const everything = useMemo(() => Object.values(state.conversations), [state.conversations])
  const site = (kind: Conversation['globalKind']) => everything.find((c) => c.isGlobal && c.globalKind === kind)
  const box = site('suggestions')
  const generalConv = site('general')
  const general = generalConv?.archived ? undefined : generalConv
  const court = site('court')
  const mods = site('mods')
  const all = useMemo(() => sortConversations(everything.filter((c) => !c.isGlobal)), [everything])
  const q = filter.trim().toLowerCase()
  const mentioned = (c: Conversation) => !!state.mentioned[c.id]
  const matches = (c: Conversation) => !q || convTitle(c, me.id).toLowerCase().includes(q)
  const inTab = (c: Conversation) => tabMatches(c, tab, mentioned(c))

  const live = all.filter((c) => !c.archived)
  const counts: Record<SidebarTab, number> = {
    all: live.length,
    unread: live.filter((c) => tabMatches(c, 'unread', mentioned(c))).length,
    dms: live.filter((c) => c.type === 'dm').length,
    groups: live.filter((c) => c.type === 'group').length,
  }

  // Pinned rows follow the hand-made order (unknown ones by recency); the rest stay by recency.
  const regular = all.filter((c) => !c.archived && matches(c) && inTab(c))
  const rank = (id: number) => { const i = pinOrder.indexOf(id); return i < 0 ? Infinity : i }
  const folders = useFolders()
  const folderIds = new Set(folders.map((f) => f.id))
  const folderOf = (c: Conversation) => (c.folderId != null && folderIds.has(c.folderId) ? c.folderId : null)
  const pinned = regular.filter((c) => c.pinned).sort((a, b) => rank(a.id) - rank(b.id))
  const others = regular.filter((c) => !c.pinned && folderOf(c) === null)
  const inFolder = (f: ChatFolder) => regular.filter((c) => !c.pinned && folderOf(c) === f.id)
  const [dropFolder, setDropFolder] = useState<number | null>(null)
  const archivedCount = all.filter((c) => c.archived).length
  const archivedRows = showArchived ? all.filter((c) => c.archived && matches(c) && inTab(c)) : []

  const globals = [general, box, court, mods].filter((c): c is Conversation => !!c)
  const unreadTotal = [...live, ...globals].reduce((n, c) => n + (c.unreadCount > 0 ? 1 : 0), 0)
  const markAllRead = () => {
    for (const c of [...live, ...globals]) if (c.unreadCount > 0 && c.lastMessage) actions.markRead(c.id, c.lastMessage.id)
  }

  const typingFor = (c: Conversation) =>
    Object.entries(state.typing[c.id] ?? {}).map(([uid, t]) => nameIn(c, Number(uid), t.displayName)).filter(Boolean)

  useFlip(listRef, '.nx-row-li', [...pinned, ...folders.flatMap((f) => (f.collapsed ? [] : inFolder(f))), ...others, ...archivedRows].map((c) => c.id).join(','))

  // "/" focuses the filter (as in 1.4) unless typing or a dialog is open.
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

  const rowButtons = () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('.nx-row-main') ?? [])
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target instanceof HTMLElement) || !e.target.classList.contains('nx-row-main') || e.altKey) return
    const items = rowButtons()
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

  // Reorder pins: dragging row `from` onto row `to` puts it at that slot, then persist the whole pinned order.
  const fullPinnedIds = all.filter((c) => c.pinned && !c.archived).sort((a, b) => rank(a.id) - rank(b.id)).map((c) => c.id)
  const reorder = (from: number, to: number) => {
    if (from === to) return
    const ids = fullPinnedIds.filter((id) => id !== from)
    const at = ids.indexOf(to)
    ids.splice(at < 0 ? ids.length : at + (fullPinnedIds.indexOf(from) < fullPinnedIds.indexOf(to) ? 1 : 0), 0, from)
    setPinOrder(ids)
  }
  const move = (id: number, dir: -1 | 1) => {
    const ids = [...fullPinnedIds]
    const i = ids.indexOf(id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    setPinOrder(ids)
  }
  const canDrag = !q && pinned.length > 1

  const fail = (err: unknown) => toast.error(errorMessage(err))
  const fileInto = (c: Conversation, folderId: number | null) => void setConversationPrefs(c.id, { folderId }).catch(fail)
  const newFolder = async (then?: Conversation) => {
    const name = (await promptDialog({ title: 'New category', label: 'Category name', placeholder: 'e.g. Friends, School, Projects', maxLength: 32, testid: 'folder-name-input' }))?.trim()
    if (!name) return
    try {
      const list = await createFolder(name)
      if (then) { const f = list.reduce<ChatFolder | undefined>((a, x) => (x.name === name && (!a || x.id > a.id) ? x : a), undefined); if (f) fileInto(then, f.id) }
    } catch (err) { fail(err) }
  }
  const folderItemsFor = (c: Conversation): MenuItemDef[] => {
    const cur = folderOf(c)
    return [
      { id: 'fsep', label: '', separator: true },
      ...folders.filter((f) => f.id !== cur).map((f): MenuItemDef => ({ id: `f${f.id}`, label: `Move to ${f.name}`, icon: <Icon name="chevron-right" size={16} />, testid: 'conv-move-folder', onSelect: () => fileInto(c, f.id) })),
      ...(cur !== null ? [{ id: 'funfile', label: 'Remove from category', icon: <Icon name="close" size={16} />, testid: 'conv-unfile', onSelect: () => fileInto(c, null) }] : []),
      { id: 'fnew', label: 'New category…', icon: <Icon name="plus" size={16} />, testid: 'conv-new-folder', onSelect: () => void newFolder(c) },
    ]
  }
  const draggingConv = dragId !== null ? all.find((c) => c.id === dragId) : undefined
  const dropProps = (folderId: number | null) => ({
    onDragOver: (e: DragEvent) => { if (draggingConv) { e.preventDefault(); setDropFolder(folderId ?? 0) } },
    onDragLeave: () => setDropFolder(null),
    onDrop: (e: DragEvent) => { e.preventDefault(); if (draggingConv) { if (draggingConv.pinned) void setConversationPrefs(draggingConv.id, { pinned: false, folderId }).catch(fail); else fileInto(draggingConv, folderId) } setDropFolder(null); setDragId(null) },
  })

  const row = (c: Conversation, isPinned: boolean) => {
    const other = c.type === 'dm' ? otherMember(c, me.id) : undefined
    return (
      <Row
        key={c.id}
        conv={c}
        me={me}
        active={c.id === state.activeId}
        mentioned={mentioned(c)}
        typingNames={typingFor(c)}
        blocked={other ? state.blockedIds.includes(other.id) : false}
        staff={staff}
        draggable={!q && !coarsePointer() && (isPinned ? canDrag || folders.length > 0 : folders.length > 0)}
        dragging={dragId === c.id}
        onDragStart={() => setDragId(c.id)}
        onDragOverRow={(e) => { if (dragId !== null && isPinned) e.preventDefault() }}
        onDrop={() => { if (dragId !== null && isPinned) reorder(dragId, c.id); setDragId(null) }}
        onDragEnd={() => setDragId(null)}
        onMove={isPinned && canDrag ? (dir) => move(c.id, dir) : undefined}
        folderItems={folderItemsFor(c)}
        onOpen={onOpened}
      />
    )
  }

  /** A site channel: one small tile, always in the same spot above your chats. */
  const place = (c: Conversation, name: string, icon: ReactElement, testid: string, label: string) => (
    <button
      type="button"
      className={`nx-place${c.id === state.activeId ? ' is-active' : ''}${c.notify === 'none' ? ' is-muted' : ''}`}
      data-testid={testid}
      aria-current={c.id === state.activeId ? 'true' : undefined}
      aria-label={`${label}${c.unreadCount > 0 ? `, ${c.unreadCount} unread` : ''}${c.notify === 'none' ? ', muted' : ''}`}
      onClick={() => { onOpened(); void actions.openConversation(c.id) }}
    >
      {icon}<span className="nx-place-name">{name}</span>
      {c.unreadCount > 0 && <span key={c.unreadCount} className="nx-place-n" data-testid={`${testid}-unread`} aria-hidden="true">{c.unreadCount > 99 ? '99+' : c.unreadCount}</span>}
    </button>
  )

  const emptyText = all.length === 0 ? EMPTY_TAB_TEXT.all : q ? `Nothing matches "${filter.trim()}".` : EMPTY_TAB_TEXT[tab]
  const none = pinned.length === 0 && others.length === 0 && archivedRows.length === 0 && folders.every((f) => inFolder(f).length === 0)

  const newItems: MenuItemDef[] = [
    { id: 'dm', label: 'New direct message', icon: <Icon name="chat" size={16} />, testid: 'new-dm-button', onSelect: () => onDialog({ kind: 'newDm' }) },
    { id: 'group', label: 'New group', icon: <Icon name="users" size={16} />, testid: 'new-group-button', onSelect: () => onDialog({ kind: 'newGroup' }) },
    { id: 'bring', label: 'Bring your friend group', icon: <Icon name="sparkle" size={16} />, testid: 'bring-button', onSelect: () => openBringGroup() },
    { id: 'invite', label: 'Invite friends', icon: <LinkGlyph size={16} />, testid: 'invite-button', onSelect: () => onDialog({ kind: 'invite' }) },
  ]
  const moreItems: MenuItemDef[] = [
    { id: 'search', label: 'Search messages', icon: <Icon name="search" size={16} />, testid: 'search-button', onSelect: () => onDialog({ kind: 'search' }) },
    { id: 'saved', label: 'Saved messages', icon: <BookmarkGlyph size={16} />, testid: 'saved-button', hidden: phone, onSelect: () => onDialog({ kind: 'saved' }) },
    { id: 'discover', label: 'Find people', icon: <Icon name="users" size={16} />, testid: 'discover-button', hidden: phone, onSelect: () => onDialog({ kind: 'discover' }) },
    { id: 'news', label: 'Announcements', hint: announceUnread ? 'New' : undefined, icon: <MegaphoneGlyph size={16} />, testid: 'announcements-button', hidden: phone, onSelect: () => onDialog({ kind: 'announcements' }) },
    { id: 'watch', label: 'Watch a chat', hint: phone ? undefined : 'Ctrl+Shift+E', icon: <Icon name="eye" size={16} />, testid: 'watch-button', hidden: !(can(me, 'view_conversations') && can(me, 'spectate_conversations')), onSelect: () => openWatchPicker() },
    { id: 's', label: '', separator: true },
    { id: 'markall', label: 'Mark all as read', hint: unreadTotal > 0 ? String(unreadTotal) : undefined, icon: <Icon name="check" size={16} />, testid: 'mark-all-read', disabled: unreadTotal === 0, onSelect: markAllRead },
    { id: 'folder', label: 'New category', icon: <Icon name="plus" size={16} />, testid: 'folder-new', onSelect: () => void newFolder() },
    { id: 'install', label: 'Install app', icon: <Icon name="home" size={16} />, testid: 'install-app', hidden: phone || !install.canInstall, onSelect: () => void install.promptInstall() },
    { id: 'hide', label: 'Hide sidebar', icon: <Icon name="chevron-left" size={16} />, testid: 'sidebar-collapse', hidden: phone, onSelect: () => setCollapsed(true) },
  ]

  return (
    <aside className="nx-sidebar-inner" aria-label="Conversations">
      <div className="nx-sb-head">
        {phone ? <h1 className="nx-chats-h">Chats</h1> : <button type="button" className={`nx-brand${homeActive ? ' is-home' : ''}`} aria-label="Home" aria-pressed={homeActive} title="Home" data-testid="rail-home" onClick={onHome}>
          <span className="nx-brand-logo" aria-hidden="true">
            <span className="nx-brand-face nx-brand-face--logo"><Logo size={34} /></span>
            <span className="nx-brand-face nx-brand-face--home"><Icon name="home" size={19} /></span>
          </span>
          <span className="nx-brand-words" aria-hidden="true"><span className="nx-brand-word nx-brand-word--name">SillyChat</span><span className="nx-brand-word nx-brand-word--home">Home</span></span>
        </button>}
        {showAdmin && (
          <button type="button" className={`nx-sb-admin${adminCount > 0 ? ' has-work' : ''}`} data-testid="admin-button" title="Admin" aria-label={adminCount > 0 ? `Admin, ${adminCount} waiting` : 'Admin'} onClick={onAdmin}>
            <Icon name="shield" size={19} />
            {adminCount > 0 && <span className="nx-sb-admin-n" data-testid="admin-badge">{adminCount > 99 ? '99+' : adminCount}</span>}
          </button>
        )}
        <div className="nx-sb-tools" data-testid="sb-dock">
          <IconButton label={announceUnread && !phone ? 'Menu (new announcement)' : 'Menu'} size="sm" className="nx-sb-menu" data-testid="more-menu" aria-haspopup="menu" aria-expanded={menu?.kind === 'more'} onClick={(e) => { const el = e.currentTarget; setMenu((m) => (m?.kind === 'more' ? null : { kind: 'more', el })) }}>
            <Icon name="more" size={20} />
            {announceUnread && !phone && <span className="nx-dot" data-testid="announcements-unread" aria-hidden="true" />}
          </IconButton>
          <button type="button" className="nx-sb-new" data-testid="new-menu" aria-label="New chat" aria-haspopup="menu" aria-expanded={menu?.kind === 'new'} onClick={(e) => { const el = e.currentTarget; setMenu((m) => (m?.kind === 'new' ? null : { kind: 'new', el })) }}>
            <Icon name="plus" size={20} />
          </button>
        </div>
        {menu && <FloatMenu anchor={menu.el} onClose={() => setMenu(null)} label={menu.kind === 'new' ? 'New chat' : 'More'} items={menu.kind === 'new' ? newItems : moreItems} />}
      </div>

      <div className="nx-filter" role="search">
        <Icon name="search" size={16} />
        <input
          ref={inputRef}
          type="search"
          placeholder="Find a chat"
          aria-label="Filter conversations"
          data-testid="sidebar-filter-input"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && filter) { e.preventDefault(); setFilter('') }
            else if (e.key === 'ArrowDown') { const f = rowButtons()[0]; if (f) { e.preventDefault(); f.focus() } }
          }}
        />
        {filter && (
          <button type="button" className="nx-filter-clear" aria-label="Clear filter" data-testid="sidebar-filter-clear" onClick={() => { setFilter(''); inputRef.current?.focus() }}>
            <Icon name="close" size={14} />
          </button>
        )}
      </div>

      <div className="nx-folders" role="group" aria-label="Show conversations">
        {SIDEBAR_TABS.map((t) => (
          <button
            key={t}
            type="button"
            className={`nx-folder${tab === t ? ' is-on' : ''}`}
            aria-pressed={tab === t}
            data-testid={`folder-tab-${t}`}
            onClick={() => { onTab(t); storeTab(t) }}
          >
            <span>{TAB_LABEL[t]}</span>
            {t === 'unread' && counts.unread > 0 && <span className="nx-folder-count hot" data-testid={`folder-count-${t}`}>{counts[t]}</span>}
          </button>
        ))}
      </div>

      <div className="nx-convs" ref={listRef} onKeyDown={onListKey}>
        <div className="nx-places" role="group" aria-label="Channels">
          {general && place(general, 'general', <Icon name="hash" size={17} />, 'general-channel', 'general channel')}
          {box && place(box, 'Suggestions', <BulbGlyph size={17} />, 'suggestion-box', 'Suggestion box')}
        </div>
        {(court || mods) && (
          <div className="nx-places nx-places--staff" role="group" aria-label="Staff">
            {court && place(court, 'court', <GavelGlyph size={17} />, 'staff-channel-court', 'court, owner and admins only')}
            {mods && place(mods, 'mods', <Icon name="users" size={17} />, 'staff-channel-mods', 'mods, staff only')}
          </div>
        )}
        {pinned.length > 0 && <div className="nx-section">Pinned</div>}
        {pinned.length > 0 && <ul className="nx-ul" aria-label="Pinned conversations">{pinned.map((c) => row(c, true))}</ul>}
        {folders.map((f) => (
          <FolderBlock key={f.id} folder={f} rows={inFolder(f)} first={folders[0].id === f.id} last={folders[folders.length - 1].id === f.id}
            dropping={dropFolder === f.id} dropProps={dropProps(f.id)} render={(c) => row(c, false)} filtering={!!q || tab !== 'all'} />
        ))}
        {others.length > 0 && (pinned.length > 0 || folders.length > 0) && <div className={`nx-section${dropFolder === 0 ? ' is-drop' : ''}`} {...dropProps(null)}>Chats</div>}
        {others.length > 0 && <ul className="nx-ul" aria-label="Conversations">{others.map((c) => row(c, false))}</ul>}
        {none && (
          <div className="nx-empty">
            <div className="nx-empty-title">{all.length === 0 ? 'Start a conversation' : 'Nothing to show'}</div>
            <div className="nx-empty-body">{emptyText}</div>
            {all.length === 0 && <button type="button" className="ds-btn ds-btn--primary ds-btn--sm" onClick={() => onDialog({ kind: 'newDm' })}>New direct message</button>}
          </div>
        )}
        {archivedCount > 0 && (
          <button type="button" className="nx-archived-toggle" data-testid="archived-toggle" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
            <Icon name="chevron-right" size={14} style={{ transform: showArchived ? 'rotate(90deg)' : undefined }} />
            Archived ({archivedCount})
          </button>
        )}
        {archivedRows.length > 0 && <ul className="nx-ul" aria-label="Archived conversations">{archivedRows.map((c) => row(c, false))}</ul>}

        {general?.archived && (
          <button type="button" className="nx-link" data-testid="show-general" onClick={() => void setConversationPrefs(general.id, { archived: false }).catch((e) => toast.error(errorMessage(e)))}>
            Show #general
          </button>
        )}
      </div>
    </aside>
  )
}
