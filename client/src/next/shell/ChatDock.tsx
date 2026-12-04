import { useMemo, useRef, useState } from 'react'
import { actions } from '../../actions'
import { errorMessage } from '../../api'
import { setConversationPrefs } from '../../featureActions'
import { openPanel, togglePanel, usePanelState } from '../../components/panel/panelState'
import { markConversationRead } from '../../components/sidebar/sidebarActions'
import type { Conversation, Dialog } from '../../types'
import { toast } from '../../ui'
import { Dock, Icon, type DockItem } from '../../ds'
import { ConvMenuFloat, openChatTheme } from './convActions'
import { useDockTestIds } from './hooks'
import { BookmarkGlyph, InfoGlyph } from './icons'

/**
 * The floating dock. It holds every 1.4 chat-toolbar action: details panel, mute, group settings and the chat menu
 * (pin, mark read, notifications, archive, theme, details, block, leave), plus search, saved and pinned messages.
 * Labels expand on hover or focus (ds Dock). The rarer actions live in the "More" menu and the info panel.
 */
export function ChatDock({ conv, meId, blocked, staff, onDialog, onPinned }: { conv: Conversation; meId: number; blocked: boolean; staff: boolean; onDialog: (d: Dialog) => void; onPinned: () => void }) {
  const panel = usePanelState()
  const wrap = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const isGroup = conv.type === 'group' && !conv.isGlobal
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted).length
  const fail = (e: unknown) => toast.error(errorMessage(e))

  const { items, ids } = useMemo(() => {
    const list: { id: string; testid?: string; item: DockItem }[] = [
      { id: 'info', testid: 'panel-toggle', item: { id: 'info', label: panel.open ? 'Hide details' : 'Chat details', icon: <InfoGlyph size={22} />, onSelect: () => togglePanel() } },
      { id: 'search', testid: 'dock-search', item: { id: 'search', label: 'Search', icon: <Icon name="search" size={22} />, onSelect: () => onDialog({ kind: 'search' }) } },
      { id: 'pins', testid: 'dock-pinned', item: { id: 'pins', label: 'Pinned', icon: <Icon name="pin" size={22} />, badge: pins > 0 ? pins : undefined, onSelect: onPinned } },
      { id: 'saved', testid: 'dock-saved', item: { id: 'saved', label: 'Saved', icon: <BookmarkGlyph size={22} />, onSelect: () => onDialog({ kind: 'saved' }) } },
      { id: 'mute', testid: 'mute-toggle', item: { id: 'mute', label: conv.muted ? 'Unmute' : 'Mute', icon: <Icon name={conv.muted ? 'ban' : 'bell'} size={22} />, onSelect: () => void actions.setMuted(conv.id, !conv.muted).catch(fail) } },
      ...(!conv.isGlobal ? [{ id: 'pin', testid: 'dock-pin-chat', item: { id: 'pin', label: conv.pinned ? 'Unpin chat' : 'Pin chat', icon: <Icon name="star" size={22} />, onSelect: () => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail) } }] : []),
      ...(conv.unreadCount > 0 && conv.lastMessage ? [{ id: 'read', testid: 'dock-mark-read', item: { id: 'read', label: 'Mark read', icon: <Icon name="check" size={22} />, onSelect: () => void markConversationRead(conv).catch(fail) } }] : []),
      ...(!conv.isGlobal || staff ? [{ id: 'theme', testid: 'dock-theme', item: { id: 'theme', label: 'Chat theme', icon: <Icon name="palette" size={22} />, onSelect: openChatTheme } }] : []),
      ...(isGroup ? [{ id: 'group', testid: 'group-settings-button', item: { id: 'group', label: 'Group settings', icon: <Icon name="settings" size={22} />, onSelect: () => onDialog({ kind: 'group', conversationId: conv.id }) } }] : []),
      { id: 'more', testid: 'chat-menu', item: { id: 'more', label: 'More', icon: <Icon name="more" size={22} />, onSelect: () => setMenu((m) => (m ? null : wrap.current?.querySelector<HTMLElement>('[data-testid="chat-menu"]') ?? null)) } },
    ]
    return { items: list.map((l) => l.item), ids: list.map((l) => l.testid ?? '') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conv, panel.open, pins, isGroup, staff])

  useDockTestIds(wrap, ids, ids.join(','))

  return (
    <div className="nx-dock-wrap" ref={wrap}>
      <Dock items={items} activeId={panel.open ? 'info' : undefined} aria-label="Chat tools" />
      {menu && <ConvMenuFloat anchor={menu} onClose={() => setMenu(null)} conv={conv} meId={meId} blocked={blocked} staff={staff} variant="header" onDetails={() => openPanel('info')} />}
    </div>
  )
}
