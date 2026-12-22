import { useState, type ReactNode } from 'react'
import { actions } from '../../actions'
import { errorMessage } from '../../api'
import { setConversationPrefs } from '../../featureActions'
import { openPanel, togglePanel, usePanelState } from '../../components/panel/panelState'
import { markConversationRead } from '../../components/sidebar/sidebarActions'
import type { Conversation, Dialog } from '../../types'
import { toast } from '../../ui'
import { Badge, Icon, IconButton } from '../../ds'
import { ConvMenuFloat, openChatTheme } from './convActions'
import { openAddPeople } from './GroupCrew'
import { CallButton } from './CallBar'
import { BookmarkGlyph, InfoGlyph } from './icons'

interface Props { conv: Conversation; meId: number; blocked: boolean; staff: boolean; mobile: boolean; onDialog: (d: Dialog) => void; onPinned: () => void }

/**
 * Chat actions, in the top bar (the old floating dock is gone). Every 1.4 chat-toolbar action is here or in "More":
 * search, pinned, saved, mute, pin chat, mark read, chat theme, group settings, details panel, chat menu.
 * Phones keep search, pinned, details and More; the rest fold into More.
 */
export function ChatActions({ conv, meId, blocked, staff, mobile, onDialog, onPinned }: Props) {
  const panel = usePanelState()
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const isGroup = conv.type === 'group' && !conv.isGlobal
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted).length
  const fail = (e: unknown) => toast.error(errorMessage(e))
  const b = (testid: string, label: string, icon: ReactNode, onClick: () => void, extra?: ReactNode, on?: boolean) => (
    <IconButton key={testid} label={label} data-testid={testid} className={`nx-act${on ? ' is-on' : ''}`} onClick={onClick}>{icon}{extra}</IconButton>
  )
  return (
    <div className="nx-top-actions">
      <CallButton conv={conv} />
      {!mobile && isGroup && b('add-people', 'Add people', <Icon name="plus" size={20} />, openAddPeople)}
      {b('chat-search', 'Search messages', <Icon name="search" size={20} />, () => onDialog({ kind: 'search' }))}
      {(!mobile || pins > 0) && b('pinned-count', pins > 0 ? `Pinned messages, ${pins}` : 'Pinned messages', <Icon name="pin" size={20} />, onPinned, pins > 0 && <span className="nx-pin-badge"><Badge kind="soft">{pins}</Badge></span>)}
      {!mobile && b('dock-saved', 'Saved messages', <BookmarkGlyph size={20} />, () => onDialog({ kind: 'saved' }))}
      {!mobile && b('mute-toggle', conv.muted ? 'Unmute' : 'Mute', <Icon name={conv.muted ? 'ban' : 'bell'} size={20} />, () => void actions.setMuted(conv.id, !conv.muted).catch(fail), undefined, conv.muted)}
      {!mobile && !conv.isGlobal && b('dock-pin-chat', conv.pinned ? 'Unpin chat' : 'Pin chat', <Icon name="star" size={20} />, () => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail), undefined, conv.pinned)}
      {!mobile && conv.unreadCount > 0 && conv.lastMessage && b('dock-mark-read', 'Mark read', <Icon name="check" size={20} />, () => void markConversationRead(conv).catch(fail))}
      {!mobile && (!conv.isGlobal || staff) && b('dock-theme', 'Chat theme', <Icon name="palette" size={20} />, openChatTheme)}
      {!mobile && isGroup && b('group-settings-button', 'Group settings', <Icon name="users" size={20} />, () => onDialog({ kind: 'group', conversationId: conv.id }))}
      {/* Phones: tapping the chat name opens the details. */}
      {!mobile && b('panel-toggle', panel.open ? 'Hide details' : 'Chat details', <InfoGlyph size={20} />, () => togglePanel(), undefined, panel.open)}
      <IconButton label="More" data-testid="chat-menu" className="nx-act" onClick={(e) => { const el = e.currentTarget; setMenu((m) => (m ? null : el)) }}><Icon name="more" size={20} /></IconButton>
      {menu && <ConvMenuFloat anchor={menu} onClose={() => setMenu(null)} conv={conv} meId={meId} blocked={blocked} staff={staff} variant="header" extra={mobile && isGroup ? [{ id: 'add', label: 'Add people', icon: <Icon name="plus" size={16} />, testid: 'conv-add-people', onSelect: openAddPeople }] : undefined} onDetails={() => openPanel('info')} />}
    </div>
  )
}
