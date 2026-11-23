import { useMemo, useState, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { convAvatar, convTitle, otherMember, previewText, sortConversations } from '../conv'
import { formatListTime } from '../format'
import { useAppState } from '../hooks'
import type { Conversation, Dialog, Me } from '../types'
import { Avatar, PresenceDot } from './Avatar'
import { AdminButton } from './admin/AdminButton'
import { Icon, IconButton } from './Icon'
import { ConvMenu } from './ConvMenu'
import { FIcon } from './featureIcons'
import { useDraft } from '../drafts'

const STATUS_LABEL: Record<string, string> = { online: 'Online', away: 'Away', dnd: 'Do not disturb', invisible: 'Invisible' }

interface SidebarProps {
  me: Me
  onDialog: (dialog: Dialog) => void
}

export function Sidebar({ me, onDialog }: SidebarProps) {
  const state = useAppState()
  const [filter, setFilter] = useState('')
  const all = useMemo(() => sortConversations(Object.values(state.conversations)), [state.conversations])
  const q = filter.trim().toLowerCase()
  const [showArchived, setShowArchived] = useState(false)
  const matching = q ? all.filter((c) => convTitle(c, me.id).toLowerCase().includes(q)) : all
  // Pinned chats float to the top; archived chats sit behind the "Archived (n)" toggle.
  const regular = matching.filter((c) => !c.archived)
  const visible = [...regular.filter((c) => c.pinned), ...regular.filter((c) => !c.pinned)]
  const archivedCount = all.filter((c) => c.archived).length
  const archivedRows = showArchived ? matching.filter((c) => c.archived) : []

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span>SillyChat</span>
        </div>
        <div className="head-actions">
          {me.role === 'admin' && <AdminButton onClick={() => onDialog({ kind: 'admin' })} />}
          <IconButton label="Search messages" testid="search-button" onClick={() => onDialog({ kind: 'search' })}>
            <Icon name="search" />
          </IconButton>
          <IconButton label="New direct message" testid="new-dm-button" onClick={() => onDialog({ kind: 'newDm' })}>
            <Icon name="chat" />
          </IconButton>
          <IconButton label="New group" testid="new-group-button" onClick={() => onDialog({ kind: 'newGroup' })}>
            <Icon name="users" />
          </IconButton>
          <IconButton label="Settings" testid="settings-button" onClick={() => onDialog({ kind: 'settings' })}>
            <Icon name="sliders" />
          </IconButton>
        </div>
      </div>

      <div className="sidebar-filter">
        <Icon name="search" size={16} />
        <input
          placeholder="Filter conversations"
          aria-label="Filter conversations"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      <div className="conv-list">
        {visible.map((c) => (
          <ConversationRow key={c.id} conv={c} meId={me.id} active={c.id === state.activeId} mentioned={!!state.mentioned[c.id]} />
        ))}
        {visible.length === 0 && archivedCount === 0 && (
          <div className="empty-list">
            {all.length === 0
              ? 'No conversations yet. Start a chat with the buttons above.'
              : 'No conversations match your filter.'}
          </div>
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
        {archivedRows.map((c) => (
          <ConversationRow key={c.id} conv={c} meId={me.id} active={c.id === state.activeId} mentioned={!!state.mentioned[c.id]} />
        ))}
      </div>
      <button type="button" className="me-card" data-testid="me-card" onClick={() => onDialog({ kind: 'settings' })} title="Profile & settings">
        <span className="me-avatar">
          <Avatar name={me.displayName} color={me.avatarColor} url={me.avatarUrl} size={34} />
          <PresenceDot user={{ online: me.status !== 'invisible', status: me.status, lastSeen: null }} />
        </span>
        <span className="me-text">
          <span className="me-name" data-testid="me-displayname">{me.displayName}</span>
          <span className="me-status">@{me.username} · {STATUS_LABEL[me.status] ?? me.status}</span>
        </span>
      </button>
    </aside>
  )
}

function ConversationRow({
  conv,
  meId,
  active,
  mentioned,
}: {
  conv: Conversation
  meId: number
  active: boolean
  mentioned: boolean
}) {
  const title = convTitle(conv, meId)
  const avatar = convAvatar(conv, meId)
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  const draft = useDraft(conv.id).replace(/\s+/g, ' ').trim()
  const open = () => void actions.openConversation(conv.id)

  return (
    <div
      role="button"
      tabIndex={0}
      className={`conv-item${active ? ' active' : ''}`}
      data-testid="conversation-item"
      data-conversation-id={conv.id}
      onClick={open}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }}
    >
      <div className="avatar-wrap">
        <Avatar name={avatar.name} color={avatar.color} url={avatar.url} />
        {other && <PresenceDot user={other} />}
      </div>
      <div className="conv-body">
        <div className="conv-row">
          {conv.pinned && (
            <span className="conv-pin-icon" title="Pinned">
              <FIcon name="pin" size={12} />
            </span>
          )}
          <span className="conv-title">{title}</span>
          {conv.lastMessage && <span className="conv-time">{formatListTime(conv.lastMessage.createdAt)}</span>}
          <ConvMenu conv={conv} />
        </div>
        <div className="conv-row">
          {draft && !active ? (
            <span className="conv-preview draft-preview">
              <span className="draft-label">Draft:</span> {draft}
            </span>
          ) : (
            <span className="conv-preview">{previewText(conv, meId)}</span>
          )}
          {mentioned && (
            <span className="mention-badge" data-testid="mention-badge" title="You were mentioned">
              @
            </span>
          )}
          {conv.unreadCount > 0 && (
            <span className="unread-badge" data-testid="unread-badge">
              {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
