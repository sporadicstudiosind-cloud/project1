import { useState, type ReactNode } from 'react'
import { openPanel, togglePanel, usePanelState } from '../../components/panel/panelState'
import type { Conversation, Dialog } from '../../types'
import { Badge, Icon, IconButton } from '../../ds'
import { ConvMenuFloat } from './convActions'
import { openAddPeople } from './GroupCrew'
import { CallButton } from './CallBar'
import { AddPersonGlyph, InfoGlyph } from './icons'

interface Props { conv: Conversation; meId: number; blocked: boolean; staff: boolean; mobile: boolean; onDialog: (d: Dialog) => void; onPinned: () => void }

/** Chat actions in the top bar: the few people use every day. Everything else is one tap away in More. */
export function ChatActions({ conv, meId, blocked, staff, mobile, onDialog, onPinned }: Props) {
  const panel = usePanelState()
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const isGroup = conv.type === 'group' && !conv.isGlobal
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted).length
  const b = (testid: string, label: string, icon: ReactNode, onClick: () => void, extra?: ReactNode, on?: boolean) => (
    <IconButton key={testid} label={label} data-testid={testid} className={`nx-act${on ? ' is-on' : ''}`} onClick={onClick}>{icon}{extra}</IconButton>
  )
  return (
    <div className="nx-top-actions">
      <CallButton conv={conv} />
      {!mobile && isGroup && b('add-people', 'Add people', <AddPersonGlyph size={20} />, openAddPeople)}
      {pins > 0 && b('pinned-count', `Pinned messages, ${pins}`, <Icon name="pin" size={20} />, onPinned, <span className="nx-pin-badge"><Badge kind="soft">{pins}</Badge></span>)}
      {!mobile && b('chat-search', 'Search messages', <Icon name="search" size={20} />, () => onDialog({ kind: 'search' }))}
      {/* Phones: tapping the chat name opens the details. */}
      {!mobile && b('panel-toggle', panel.open ? 'Hide details' : 'Chat details', <InfoGlyph size={20} />, () => togglePanel(), undefined, panel.open)}
      <IconButton label="More" data-testid="chat-menu" className="nx-act" aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => { const el = e.currentTarget; setMenu((m) => (m ? null : el)) }}><Icon name="more" size={20} /></IconButton>
      {menu && <ConvMenuFloat anchor={menu} onClose={() => setMenu(null)} conv={conv} meId={meId} blocked={blocked} staff={staff} variant="header"
        onDetails={() => openPanel('info')} onGroupSettings={isGroup ? () => onDialog({ kind: 'group', conversationId: conv.id }) : undefined}
        extra={mobile ? [
          { id: 'find', label: 'Search messages', icon: <Icon name="search" size={16} />, testid: 'chat-search', onSelect: () => onDialog({ kind: 'search' }) },
          { id: 'add', label: 'Add people', icon: <AddPersonGlyph size={16} />, testid: 'conv-add-people', hidden: !isGroup, onSelect: openAddPeople },
        ] : undefined} />}
    </div>
  )
}
