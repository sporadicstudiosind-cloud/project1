import { useMemo, useState, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { convAvatar, convTitle, otherMember, previewText, sortConversations } from '../conv'
import { formatListTime } from '../format'
import { useAppState } from '../hooks'
import type { Conversation, Dialog, Me } from '../types'
import { Avatar, PresenceDot } from './Avatar'
import { Icon, IconButton } from './Icon'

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
  const visible = q ? all.filter((c) => convTitle(c, me.id).toLowerCase().includes(q)) : all

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span>SillyChat</span>
        </div>
        <div className="head-actions">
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
          <ConversationRow key={c.id} conv={c} meId={me.id} active={c.id === state.activeId} />
        ))}
        {visible.length === 0 && (
          <div className="empty-list">
            {all.length === 0
              ? 'No conversations yet. Start a chat with the buttons above.'
              : 'No conversations match your filter.'}
          </div>
        )}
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

function ConversationRow({ conv, meId, active }: { conv: Conversation; meId: number; active: boolean }) {
  const title = convTitle(conv, meId)
  const avatar = convAvatar(conv, meId)
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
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
          <span className="conv-title">{title}</span>
          {conv.lastMessage && <span className="conv-time">{formatListTime(conv.lastMessage.createdAt)}</span>}
        </div>
        <div className="conv-row">
          <span className="conv-preview">{previewText(conv, meId)}</span>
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
