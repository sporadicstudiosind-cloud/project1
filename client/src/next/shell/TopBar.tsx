import { convAvatar, convTitle, nameIn, otherMember, presenceLabel, presenceState } from '../../conv'
import { useAppState } from '../../hooks'
import { openProfile } from '../../components/UserLink'
import { openPanel } from '../../components/panel/panelState'
import type { Conversation, Me } from '../../types'
import { Avatar, Badge, Button, Icon, IconButton } from '../../ds'

interface Props {
  me: Me
  conv: Conversation | undefined
  spectating: boolean
  collapsed: boolean
  mobile: boolean
  onMenu: () => void
  onExpand: () => void
  onSearch: () => void
  onPinned: () => void
  onExitSpectate: () => void
}

/** Floating global top bar. Blends with the chat header: avatar, name, members online, search-in-chat, pinned count. */
export function TopBar({ me, conv, spectating, collapsed, mobile, onMenu, onExpand, onSearch, onPinned, onExitSpectate }: Props) {
  const state = useAppState()
  const lead = mobile ? (
    <IconButton label="Open chats" className="nx-top-lead" data-testid="nav-open" onClick={onMenu}><Icon name="menu" size={20} /></IconButton>
  ) : collapsed ? (
    <IconButton label="Show sidebar" className="nx-top-lead" data-testid="sidebar-expand" onClick={onExpand}><Icon name="chevron-right" size={20} /></IconButton>
  ) : null

  if (!conv) return <header className="nx-topbar ds-glass" data-testid="chat-header">{lead}<span className="nx-top-hello">SillyChat</span></header>

  const title = convTitle(conv, me.id)
  const avatar = convAvatar(conv, me.id)
  const other = conv.type === 'dm' ? otherMember(conv, me.id) : undefined
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted).length
  const typing = Object.entries(state.typing[conv.id] ?? {}).map(([uid, t]) => nameIn(conv, Number(uid), t.displayName)).filter(Boolean)
  const online = conv.members.filter((m) => m.id === me.id || m.online).length
  const sub = typing.length > 0
    ? (conv.type === 'dm' ? 'typing…' : `${typing.join(', ')} typing…`)
    : other
      ? presenceLabel(other)
      : conv.isGlobal
        ? (conv.topic || 'Everyone is here')
        : `${conv.members.length} members · ${online} online${conv.topic ? ` · ${conv.topic}` : ''}`
  const status = other ? (presenceState(other) as 'online' | 'away' | 'dnd' | 'offline') : undefined
  const head = `Open ${title} info`

  return (
    <header className="nx-topbar ds-glass" data-testid="chat-header">
      {lead}
      <button
        type="button"
        className="nx-top-avatar"
        aria-label={other ? `Open ${other.displayName}'s profile` : head}
        data-testid="chat-header-avatar"
        onClick={(e) => (other ? openProfile(other.id, e.currentTarget) : !spectating && openPanel('info'))}
      >
        <Avatar name={avatar.name} src={avatar.url ?? undefined} size="md" status={status} />
      </button>
      <button type="button" className="nx-top-title" aria-label={head} data-testid="chat-header-title" onClick={() => !spectating && openPanel('info')}>
        <span className="nx-top-name">{title}</span>
        <span className="nx-top-sub">{sub}</span>
      </button>
      <div className="nx-top-actions">
        {spectating && <Button size="sm" variant="secondary" data-testid="spectate-exit" onClick={onExitSpectate}>Exit spectating</Button>}
        <IconButton label="Search messages" data-testid="chat-search" onClick={onSearch}><Icon name="search" size={20} /></IconButton>
        {!spectating && (
          <IconButton label={pins > 0 ? `Pinned messages, ${pins}` : 'Pinned messages'} data-testid="pinned-count" className="nx-pinbtn" onClick={onPinned}>
            <Icon name="pin" size={20} />
            {pins > 0 && <span className="nx-pin-badge"><Badge kind="soft">{pins}</Badge></span>}
          </IconButton>
        )}
      </div>
    </header>
  )
}
