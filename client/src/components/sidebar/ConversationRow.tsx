import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { actions } from '../../actions'
import { useBump } from '../../motion/useBump'
import {
  activeCustomStatus,
  convAvatar,
  convTitle,
  NOTIFY_LABEL,
  notifyLevel,
  otherMember,
  previewParts,
  previewText,
} from '../../conv'
import { formatListTime } from '../../format'
import { useDraft } from '../../drafts'
import type { Conversation } from '../../types'
import { Avatar, PresenceDot } from '../Avatar'
import { UserLink } from '../UserLink'
import { ConvMenu, ConvMenuButton, type MenuAnchor } from '../ConvMenu'
import { FIcon } from '../featureIcons'
import { Icon } from '../Icon'

interface ConversationRowProps {
  conv: Conversation
  meId: number
  active: boolean
  mentioned: boolean
  /** Display names of people typing in this conversation (already filtered to others). */
  typingNames: string[]
}

function typingLabel(conv: Conversation, names: string[]): string {
  if (conv.type === 'dm' || names.length === 0) return 'typing…'
  if (names.length === 1) return `${names[0]} is typing…`
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`
  return 'Several people are typing…'
}

/**
 * One conversation in the list. The main button opens the chat; the "..." button is a sibling, so
 * screen readers and the keyboard see two separate controls. Right click, the context-menu key and
 * Shift+F10 open the row menu.
 */
export function ConversationRow({ conv, meId, active, mentioned, typingNames }: ConversationRowProps) {
  const mainRef = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; fromKeyboard: boolean } | null>(null)
  // The unread badge pops when the count grows (not when it is read).
  const unreadBump = useBump(conv.unreadCount, true)

  const title = convTitle(conv, meId)
  const avatar = convAvatar(conv, meId)
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  const status = activeCustomStatus(other)
  const draft = useDraft(conv.id).replace(/\s+/g, ' ').trim()
  const level = notifyLevel(conv)
  const showDraft = !!draft && !active && typingNames.length === 0
  const typing = typingNames.length > 0
  const parts = previewParts(conv, meId)

  const openMenu = (anchor: MenuAnchor, fromKeyboard: boolean) => setMenu({ anchor, fromKeyboard })
  const closeMenu = () => {
    const fromKeyboard = menu?.fromKeyboard
    setMenu(null)
    if (fromKeyboard) mainRef.current?.focus()
  }

  const open = () => void actions.openConversation(conv.id)

  const onMainKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      if (mainRef.current) openMenu(mainRef.current, true)
    }
  }

  const onContext = (e: MouseEvent<HTMLDivElement>) => {
    // Right clicks inside an open menu belong to the menu.
    if (e.target instanceof Element && e.target.closest('[role="menu"]')) return
    e.preventDefault()
    openMenu({ x: e.clientX, y: e.clientY }, false)
  }

  const labelParts = [
    title,
    status ? `status ${status.text || status.emoji}` : '',
    conv.pinned ? 'pinned' : '',
    conv.unreadCount > 0 ? `${conv.unreadCount} unread` : '',
    mentioned ? 'mentioned you' : '',
    level !== 'all' ? NOTIFY_LABEL[level].toLowerCase() : '',
    typing ? typingLabel(conv, typingNames) : showDraft ? `draft: ${draft}` : previewText(conv, meId),
  ].filter(Boolean)

  return (
    <div
      className={`conv-item${active ? ' active' : ''}${level === 'none' ? ' is-muted' : ''}`}
      data-testid="conversation-item"
      data-conversation-id={conv.id}
      onContextMenu={onContext}
    >
      <button
        ref={mainRef}
        type="button"
        className="conv-item-main"
        aria-current={active ? 'true' : undefined}
        aria-label={labelParts.join('. ')}
        onClick={open}
        onKeyDown={onMainKey}
      >
        <span className="avatar-wrap">
          {/* In a DM the avatar alone opens the other person's profile; the rest of the row opens the chat. */}
          {other ? (
            <UserLink userId={other.id} name={other.displayName} variant="avatar" as="span" testid="conv-avatar-profile">
              <Avatar name={avatar.name} color={avatar.color} url={avatar.url} />
            </UserLink>
          ) : (
            <Avatar name={avatar.name} color={avatar.color} url={avatar.url} />
          )}
          {other && <PresenceDot user={other} />}
        </span>
        <span className="conv-body">
          <span className="conv-row">
            {conv.pinned && (
              <span className="conv-pin-icon" aria-hidden="true">
                <FIcon name="pin" size={12} />
              </span>
            )}
            <span className="conv-title">{title}</span>
            {status?.emoji && (
              <span className="cs-emoji" aria-hidden="true" title={status.text || undefined}>
                {status.emoji}
              </span>
            )}
            {conv.lastMessage && <span className="conv-time">{formatListTime(conv.lastMessage.createdAt)}</span>}
          </span>
          <span className="conv-row">
            {typing ? (
              <span className="conv-preview conv-typing" data-testid="conv-typing">
                {typingLabel(conv, typingNames)}
              </span>
            ) : showDraft ? (
              <span className="conv-preview draft-preview">
                <span className="draft-label">Draft:</span> {draft}
              </span>
            ) : (
              <span className={`conv-preview kind-${parts.kind}`}>
                {parts.who && <span className="conv-who">{parts.who}: </span>}
                {parts.text}
              </span>
            )}
            {level !== 'all' && (
              <span className="notify-off" title={NOTIFY_LABEL[level]} aria-hidden="true">
                <Icon name="bellOff" size={13} />
              </span>
            )}
            {mentioned && (
              <span className="mention-badge" data-testid="mention-badge" title="You were mentioned" aria-hidden="true">
                @
              </span>
            )}
            {conv.unreadCount > 0 && (
              <span
                key={unreadBump}
                className="unread-badge"
                data-testid="unread-badge"
                data-bump={unreadBump > 0 ? '' : undefined}
                aria-hidden="true"
              >
                {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
              </span>
            )}
          </span>
        </span>
      </button>
      <ConvMenuButton open={!!menu} onOpen={(el) => (menu ? closeMenu() : openMenu(el, false))} />
      {menu && <ConvMenu conv={conv} meId={meId} anchor={menu.anchor} onClose={closeMenu} />}
    </div>
  )
}
