import { Fragment, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { actions } from '../actions'
import { convAvatar, convTitle, otherMember, presenceLabel } from '../conv'
import { dayLabel, isSameDay } from '../format'
import { useAppState } from '../hooks'
import { errorMessage } from '../api'
import type { Conversation, Me, Message } from '../types'
import { Avatar, PresenceDot } from './Avatar'
import { Composer } from './Composer'
import { Icon, IconButton } from './Icon'
import { MessageItem } from './MessageItem'
import { SeenByStack } from './SeenByStack'
import { BlockedNotice, ChatMenu } from './ChatMenu'
import { PinnedBar } from './PinnedBar'

const GROUP_GAP_MS = 5 * 60 * 1000
const NEAR_TOP_PX = 120
const NEAR_BOTTOM_PX = 80

type Row =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'msg'; key: string; msg: Message; first: boolean }

function buildRows(items: Message[]): Row[] {
  const rows: Row[] = []
  items.forEach((m, i) => {
    const prev = items[i - 1]
    const newDay = !prev || !isSameDay(prev.createdAt, m.createdAt)
    if (newDay) rows.push({ kind: 'day', key: `d-${m.id}`, label: dayLabel(m.createdAt) })
    const first = newDay || prev.userId !== m.userId || m.createdAt - prev.createdAt > GROUP_GAP_MS
    rows.push({ kind: 'msg', key: `m-${m.id}`, msg: m, first })
  })
  return rows
}

interface ChatViewProps {
  conversation: Conversation
  me: Me
  onBack: () => void
  onGroupSettings: (conversationId: number) => void
}

export function ChatView({ conversation: conv, me, onBack, onGroupSettings }: ChatViewProps) {
  const state = useAppState()
  const bucket = state.messages[conv.id]
  const items = useMemo(() => bucket?.items ?? [], [bucket])
  const hasMore = bucket?.hasMore ?? false
  const rows = useMemo(() => buildRows(items), [items])
  const typingNames = Object.values(state.typing[conv.id] ?? {}).map((t) => t.displayName)

  const lastOwnId = items.findLast((m) => m.userId === me.id)?.id
  const seenBy =
    lastOwnId === undefined
      ? []
      : conv.members.filter((m) => m.id !== me.id && m.lastReadMessageId >= lastOwnId)

  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const loadingRef = useRef(false)
  // Distance from the bottom before prepending older messages, so the view does not jump.
  const anchorRef = useRef<{ firstId: number | undefined; distance: number } | null>(null)

  const firstId = items[0]?.id
  const lastId = items.at(-1)?.id
  const lastUserId = items.at(-1)?.userId

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const anchor = anchorRef.current
    if (anchor && anchor.firstId !== firstId) {
      el.scrollTop = el.scrollHeight - anchor.distance
      anchorRef.current = null
      return
    }
    const ownNewest = lastUserId !== undefined && lastUserId === me.id
    if (stickRef.current || ownNewest) el.scrollTop = el.scrollHeight
  }, [firstId, lastId, lastUserId, me.id])

  const fetchOlder = async (el: HTMLDivElement) => {
    loadingRef.current = true
    setLoadingOlder(true)
    setLoadError(null)
    anchorRef.current = { firstId, distance: el.scrollHeight - el.scrollTop }
    try {
      await actions.loadOlder(conv.id)
    } catch (err) {
      anchorRef.current = null
      setLoadError(errorMessage(err))
    } finally {
      loadingRef.current = false
      setLoadingOlder(false)
    }
  }

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
    if (el.scrollTop < NEAR_TOP_PX && hasMore && !loadingRef.current) void fetchOlder(el)
  }

  const title = convTitle(conv, me.id)
  const avatar = convAvatar(conv, me.id)
  const other = conv.type === 'dm' ? otherMember(conv, me.id) : undefined
  const blockedOther = other && state.blockedIds.includes(other.id) ? other : undefined

  const subtitle = other
    ? presenceLabel(other)
    : `${conv.members.length} members${conv.topic ? ` · ${conv.topic}` : ''}`

  const typingText =
    typingNames.length === 0
      ? ''
      : typingNames.length === 1
        ? `${typingNames[0]} is typing…`
        : typingNames.length === 2
          ? `${typingNames[0]} and ${typingNames[1]} are typing…`
          : 'Several people are typing…'

  return (
    <section className="chat">
      <header className="chat-header" data-testid="chat-header">
        <IconButton label="Back" className="back-btn" onClick={onBack}>
          <Icon name="back" />
        </IconButton>
        <div className="avatar-wrap">
          <Avatar name={avatar.name} color={avatar.color} url={avatar.url} size={38} />
          {other && <PresenceDot user={other} />}
        </div>
        <div className="chat-head-text">
          <div className="chat-title">{title}</div>
          <div className="chat-sub">{subtitle}</div>
        </div>
        <div className="chat-head-actions">
          <IconButton
            label={conv.muted ? 'Unmute notifications' : 'Mute notifications'}
            testid="mute-toggle"
            onClick={() => void actions.setMuted(conv.id, !conv.muted).catch(() => {})}
          >
            <Icon name={conv.muted ? 'bellOff' : 'bell'} />
          </IconButton>
          {conv.type === 'group' && (
            <IconButton label="Group settings" testid="group-settings-button" onClick={() => onGroupSettings(conv.id)}>
              <Icon name="sliders" />
            </IconButton>
          )}
          <ChatMenu conv={conv} meId={me.id} />
        </div>
      </header>
      <PinnedBar conv={conv} />

      <div className="messages" ref={scrollRef} onScroll={onScroll}>
        {loadingOlder && <div className="loading-more">Loading earlier messages...</div>}
        {loadError && <div className="loading-more error-text">{loadError}</div>}
        {!bucket && <div className="loading-more">Loading messages...</div>}
        {bucket && items.length === 0 && <div className="chat-empty">No messages yet. Say hello!</div>}
        {rows.map((row) =>
          row.kind === 'day' ? (
            <div key={row.key} className="day-divider">
              <span>{row.label}</span>
            </div>
          ) : (
            <Fragment key={row.key}>
              <MessageItem msg={row.msg} first={row.first} me={me} conv={conv} onReply={setReplyTo} />
              {row.msg.id === lastOwnId && seenBy.length > 0 && (
                <SeenByStack members={seenBy} />
              )}
            </Fragment>
          ),
        )}
      </div>

      {typingText && (
        <div className="typing" data-testid="typing-indicator">
          {typingText}
        </div>
      )}

      {blockedOther && <BlockedNotice userId={blockedOther.id} name={blockedOther.displayName} />}
      <Composer
        conversationId={conv.id}
        replyTo={replyTo}
        onCancelReply={() => setReplyTo(null)}
        onSent={() => {
          setReplyTo(null)
          stickRef.current = true
        }}
      />
    </section>
  )
}
