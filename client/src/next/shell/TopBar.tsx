import { convAvatar, convTitle, nameIn, otherMember, presenceLabel, presenceState } from '../../conv'
import { useAppState } from '../../hooks'
import { openProfile } from '../../components/UserLink'
import { openPanel } from '../../components/panel/panelState'
import type { Conversation, Me } from '../../types'
import { Avatar, Button, Icon, IconButton } from '../../ds'
import { useEffect } from 'react'
import { hasReferrals, loadReferrals, openCredits, useReferrals } from '../../invite'
import type { Dialog } from '../../types'
import { ChatActions } from './ChatDock'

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
  blocked: boolean
  staff: boolean
  onDialog: (d: Dialog) => void
}

function Wallet({ compact }: { compact?: boolean }) {
  useEffect(() => { if (!hasReferrals()) void loadReferrals().catch(() => undefined) }, [])
  const r = useReferrals()
  if (!r) return null
  return <button type="button" className={`nx-wallet${compact ? ' is-compact' : ''}`} data-testid="wallet" aria-label={`Shop, ${r.credits} credits`} onClick={() => openCredits('shop')}><Icon name="crown" size={16} />{!compact && <>{r.credits < 10_000 ? r.credits.toLocaleString() : r.credits.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })} <span>Shop</span></>}</button>
}

/** Floating global top bar. Blends with the chat header: avatar, name, members online, search-in-chat, pinned count. */
export function TopBar({ me, conv, spectating, collapsed, mobile, onMenu, onExpand, onSearch, onPinned, onExitSpectate, blocked, staff, onDialog }: Props) {
  const state = useAppState()
  const lead = mobile ? (
    <IconButton label="Open chats" className="nx-top-lead" data-testid="nav-open" onClick={onMenu}><Icon name="menu" size={20} /></IconButton>
  ) : collapsed ? (
    <IconButton label="Show sidebar" className="nx-top-lead" data-testid="sidebar-expand" onClick={onExpand}><Icon name="chevron-right" size={20} /></IconButton>
  ) : null

  if (!conv) return <header className="nx-topbar nx-liquid" data-testid="chat-header">{lead}<span className="nx-top-hello">Home</span><Wallet /></header>

  const title = convTitle(conv, me.id)
  const avatar = convAvatar(conv, me.id)
  const other = conv.type === 'dm' ? otherMember(conv, me.id) : undefined
  const typing = Object.entries(state.typing[conv.id] ?? {}).map(([uid, t]) => nameIn(conv, Number(uid), t.displayName)).filter(Boolean)
  const online = conv.members.filter((m) => m.id === me.id || m.online).length
  const sub = typing.length > 0
    ? (conv.type === 'dm' ? 'typing…' : `${typing.join(', ')} typing…`)
    : other
      ? presenceLabel(other)
      : conv.isGlobal
        ? (conv.topic || 'Everyone is here')
        : `${conv.members.length} ${conv.members.length === 1 ? 'member' : 'members'} · ${online} online${conv.topic ? ` · ${conv.topic}` : ''}`
  const status = other ? (presenceState(other) as 'online' | 'away' | 'dnd' | 'offline') : undefined
  const head = `Open ${title} info`

  return (
    <header className="nx-topbar nx-liquid" data-testid="chat-header">
      {lead}
      <button
        type="button"
        className="nx-top-avatar"
        aria-label={other ? `Open ${other.displayName}'s profile` : head}
        data-testid="chat-header-avatar"
        onClick={(e) => (other ? openProfile(other.id, e.currentTarget) : !spectating && openPanel('info'))}
      >
        <Avatar name={avatar.name} src={avatar.url ?? undefined} size="md" status={status} color={avatar.color} effect={(other as { pfpEffect?: string } | undefined)?.pfpEffect} />
      </button>
      <button type="button" className="nx-top-title" aria-label={head} data-testid="chat-header-title" onClick={() => !spectating && openPanel('info')}>
        <span className="nx-top-name">{title}</span>
        <span className="nx-top-sub">{sub}</span>
      </button>
      {spectating ? (
        <div className="nx-top-actions">
          <Button size="sm" variant="secondary" data-testid="spectate-exit" onClick={onExitSpectate}>Exit spectating</Button>
          <IconButton label="Search messages" data-testid="chat-search" onClick={onSearch}><Icon name="search" size={20} /></IconButton>
        </div>
      ) : (
        <>
        <ChatActions conv={conv} meId={me.id} blocked={blocked} staff={staff} mobile={mobile} onDialog={onDialog} onPinned={onPinned} />
        <Wallet compact={mobile} />
        </>
      )}
    </header>
  )
}
