import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type UIEvent } from 'react'
import { actions } from '../actions'
import { convAvatar, convTitle, nameIn, otherMember, presenceLabel } from '../conv'
import { dayLabel, isSameDay } from '../format'
import { useAppState } from '../hooks'
import { errorMessage } from '../api'
import { store } from '../store'
import type { Conversation, Me, Message } from '../types'
import { EmptyState, Skeleton } from '../ui'
import { Avatar, PresenceDot } from './Avatar'
import { Composer } from './Composer'
import { Icon, IconButton } from './Icon'
import { MessageItem } from './MessageItem'
import { SeenByStack } from './SeenByStack'
import { BlockedNotice, ChatMenu } from './ChatMenu'
import { PinnedBar } from './PinnedBar'
import { ConnectionBanner } from './chat/ConnectionBanner'
import { JumpToLatest } from './chat/JumpToLatest'
import { UnreadDivider } from './chat/UnreadDivider'
import { RepliesSheetHost } from './chat/RepliesSheet'
import { openPanel } from './panel/panelState'
import { openProfile, UserLink } from './UserLink'
import './chat/scroll.css'
import './chat/spectate.css' // ---- spectate ----
import { readScrollAnchor, topVisibleAnchor, writeScrollAnchor, type ScrollAnchor } from './chat/scrollMemory'
import { SuggestionSortBar, TopSuggestions, type SuggestionSort } from './chat/TopSuggestions' // ---- algo ----

const GROUP_GAP_MS = 5 * 60 * 1000
const NEAR_TOP_PX = 120
const NEAR_BOTTOM_PX = 80
/** Show the jump button only when this far above the newest message. */
const JUMP_BUTTON_PX = 300
/** Space kept between the top of the viewport and the unread divider when scrolling to it. */
const DIVIDER_OFFSET_PX = 12
/** Must match the jump-target animation in scroll.css. */
const JUMP_FLASH_MS = 1600
/** Scroll settles this long before the reading position is remembered. */
const SCROLL_SAVE_MS = 200

type Row =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'unread'; key: string; count: number }
  | { kind: 'msg'; key: string; msg: Message; first: boolean }

/** The first message that arrived after the viewer's read position when they opened the chat. */
function firstUnreadId(items: Message[], readUpTo: number | undefined, unreadCount: number): number | null {
  if (!readUpTo || unreadCount <= 0) return null
  return items.find((m) => m.id > readUpTo)?.id ?? null
}

function buildRows(items: Message[], unreadId: number | null, unreadCount: number): Row[] {
  const rows: Row[] = []
  items.forEach((m, i) => {
    const prev = items[i - 1]
    const newDay = !prev || !isSameDay(prev.createdAt, m.createdAt)
    if (newDay) rows.push({ kind: 'day', key: `d-${m.id}`, label: dayLabel(m.createdAt) })
    if (m.id === unreadId) rows.push({ kind: 'unread', key: `u-${m.id}`, count: unreadCount })
    const first = newDay || prev.userId !== m.userId || (prev.kind ?? 'user') !== 'user' || m.createdAt - prev.createdAt > GROUP_GAP_MS
    rows.push({ kind: 'msg', key: `m-${m.id}`, msg: m, first })
  })
  return rows
}

/**
 * Places the viewer at the newest message, or at the unread divider when that is off screen. Without unread
 * messages, a remembered reading position (from before a reload) wins when its message is in the loaded page.
 * Returns whether the view should stay pinned to the bottom.
 */
function placeInitial(el: HTMLDivElement, saved: ScrollAnchor | null): boolean {
  el.scrollTop = el.scrollHeight
  const box = el.getBoundingClientRect()
  const divider = el.querySelector<HTMLElement>('[data-unread-divider]')
  if (divider) {
    const line = divider.getBoundingClientRect()
    if (line.top >= box.top && line.bottom <= box.bottom) return true
    el.scrollTop += line.top - box.top - DIVIDER_OFFSET_PX
    return false
  }
  const target = saved ? el.querySelector<HTMLElement>(`[data-message-id="${saved.messageId}"]`) : null
  if (!saved || !target) return true
  el.scrollTop += target.getBoundingClientRect().top - box.top - saved.offset
  return el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
}

function HistorySkeleton() {
  const widths = [240, 180, 300, 200, 260]
  return (
    <div className="history-skeleton" aria-hidden="true" data-testid="history-skeleton">
      {widths.map((w, i) => (
        <div key={i} className={`history-skeleton-row${i % 2 === 1 ? ' mine' : ''}`}>
          {i % 2 === 0 && <Skeleton w={32} h={32} radius={16} />}
          <Skeleton w={w} h={44} radius={16} />
        </div>
      ))}
    </div>
  )
}

interface ChatViewProps {
  conversation: Conversation
  me: Me
  onBack: () => void
  onGroupSettings: (conversationId: number) => void
  /**
   * ---- spectate ---- Staff watching live (spectate.ts): read-only. No composer, reactions, receipts, typing, pins or
   * chat settings; the message menu offers copy and the moderation actions the viewer holds. onBack exits.
   */
  spectate?: boolean
}

export function ChatView({ conversation: conv, me, onBack, onGroupSettings, spectate = false }: ChatViewProps) {
  const state = useAppState()
  const bucket = state.messages[conv.id]
  const items = useMemo(() => bucket?.items ?? [], [bucket])
  const hasMore = bucket?.hasMore ?? false
  const hasNewer = bucket?.hasNewer ?? false
  const readAnchor = state.unreadAnchor[conv.id]
  const unreadId = useMemo(
    () => firstUnreadId(items, readAnchor?.messageId, readAnchor?.count ?? 0),
    [items, readAnchor],
  )
  const rows = useMemo(() => buildRows(items, unreadId, readAnchor?.count ?? 0), [items, unreadId, readAnchor])
  const typingNames = Object.entries(state.typing[conv.id] ?? {}).map(([uid, t]) => nameIn(conv, Number(uid), t.displayName))

  // Loaded messages by id, so a reply's quote follows edits and deletions of the original while both are on screen.
  const byId = useMemo(() => new Map(items.map((m) => [m.id, m])), [items])
  const lastOwnId = items.findLast((m) => m.userId === me.id)?.id
  const seenBy =
    lastOwnId === undefined
      ? []
      : conv.members.filter((m) => m.id !== me.id && m.lastReadMessageId >= lastOwnId)

  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [suggestionSort, setSuggestionSort] = useState<SuggestionSort>('new') // ---- algo ---- Suggestion box only
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [farFromBottom, setFarFromBottom] = useState(false)
  const [newCount, setNewCount] = useState(0)
  const [ready, setReady] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  // True while the viewer is at (or near) the newest message; drives auto-scroll.
  const stickRef = useRef(true)
  const loadingRef = useRef(false)
  const positionedRef = useRef(false)
  const handledJumpRef = useRef(0)
  const bottomOnNextRef = useRef(false)
  const latestIdRef = useRef<number | undefined>(conv.lastMessage?.id)
  // Reading position remembered for this conversation before a reload; used once, at first placement.
  const savedAnchorRef = useRef<ScrollAnchor | null | undefined>(undefined)
  if (savedAnchorRef.current === undefined) savedAnchorRef.current = readScrollAnchor(me.id, conv.id)
  const saveTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    },
    [],
  )
  // Distance from the bottom before prepending older messages, so the view does not jump.
  const anchorRef = useRef<{ firstId: number | undefined; distance: number } | null>(null)
  // Newest confirmed message id once the list has settled (motion: anything newer is a live arrival).
  const settleRef = useRef<{ conv: number; lastId: number } | null>(null)

  const firstId = items[0]?.id
  const lastId = items.at(-1)?.id
  const lastUserId = items.at(-1)?.userId
  const latestId = conv.lastMessage?.id
  const latestIsMine = conv.lastMessage?.userId === me.id

  // Live arrivals for motion. A window reload that adds many messages at once is not treated as live.
  const liveFloor = settleRef.current?.conv === conv.id ? settleRef.current.lastId : Infinity
  const animateLive = items.reduce((n, m) => (m.id > liveFloor ? n + 1 : n), 0) <= 4
  const isLive = (m: Message) => m.id < 0 || (animateLive && m.id > liveFloor)

  // Keeps the view pinned to the newest message, or holds it steady when the viewer is reading history.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const pending = anchorRef.current
    if (pending && pending.firstId !== firstId) {
      el.scrollTop = el.scrollHeight - pending.distance
      anchorRef.current = null
      return
    }
    if (!positionedRef.current) {
      if (!bucket) return
      positionedRef.current = true
      setReady(true)
      stickRef.current = placeInitial(el, savedAnchorRef.current ?? null)
      return
    }
    const ownNewest = lastUserId !== undefined && lastUserId === me.id
    if (stickRef.current || ownNewest || bottomOnNextRef.current) {
      bottomOnNextRef.current = false
      stickRef.current = true
      el.scrollTop = el.scrollHeight
      setNewCount(0)
    }
  }, [firstId, lastId, lastUserId, me.id, hasNewer, bucket])

  // After the first placement, remember the newest confirmed message. Later messages above that id are live
  // arrivals, which MessageItem animates in (data-new). Older pages prepend below it and do not animate.
  useLayoutEffect(() => {
    if (!positionedRef.current) return
    settleRef.current = { conv: conv.id, lastId: items.findLast((m) => m.id > 0)?.id ?? 0 }
  })

  // Jump requests (search, pins, reply quotes, message links): scroll to the target and flash it once it is rendered.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const jump = state.jump
    if (!el || !jump || jump.conversationId !== conv.id || jump.seq === handledJumpRef.current) return
    const target = el.querySelector<HTMLElement>(`[data-message-id="${jump.messageId}"]`)
    if (!target) return
    handledJumpRef.current = jump.seq
    store.dispatch({ type: 'jumpDone', seq: jump.seq })
    positionedRef.current = true
    setReady(true)
    stickRef.current = false
    const box = el.getBoundingClientRect()
    const line = target.getBoundingClientRect()
    el.scrollTop += line.top - box.top - (el.clientHeight - line.height) / 2
    target.classList.remove('jump-target')
    void target.offsetWidth // restart the animation if the same message is jumped to twice
    target.classList.add('jump-target')
    window.setTimeout(() => target.classList.remove('jump-target'), JUMP_FLASH_MS)
  }, [state.jump, items, conv.id])

  // Count arrivals while the viewer is scrolled up, for the "New messages" pill.
  useLayoutEffect(() => {
    if (latestId === undefined || latestId === latestIdRef.current) return
    latestIdRef.current = latestId
    if (latestIsMine) return
    if (!stickRef.current) setNewCount((n) => n + 1)
  }, [latestId, latestIsMine])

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
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickRef.current = distance < NEAR_BOTTOM_PX
    setFarFromBottom(distance > JUMP_BUTTON_PX)
    if (stickRef.current) setNewCount(0)
    if (el.scrollTop < NEAR_TOP_PX && hasMore && !loadingRef.current) void fetchOlder(el)
    // Remember where the viewer is reading (nothing when at the bottom), once scrolling settles.
    if (!positionedRef.current) return
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      const node = scrollRef.current
      if (!node) return
      const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX
      if (!spectate) writeScrollAnchor(me.id, conv.id, atBottom ? null : topVisibleAnchor(node))
    }, SCROLL_SAVE_MS)
  }

  const jumpToBottom = () => {
    stickRef.current = true
    setNewCount(0)
    if (hasNewer) {
      // The loaded window does not reach the newest message: reload the newest page, then scroll.
      bottomOnNextRef.current = true
      actions.jumpToLatest(conv.id).catch(() => {
        bottomOnNextRef.current = false
      })
      return
    }
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }

  const title = convTitle(conv, me.id)
  const avatar = convAvatar(conv, me.id)
  const other = conv.type === 'dm' ? otherMember(conv, me.id) : undefined
  const blockedOther = other && state.blockedIds.includes(other.id) ? other : undefined

  const subtitle = other
    ? presenceLabel(other)
    : conv.isGlobal
      ? (conv.topic || 'Everyone is here')
      : `${conv.members.length} members${conv.topic ? ` · ${conv.topic}` : ''}`

  const typingText =
    typingNames.length === 0
      ? ''
      : typingNames.length === 1
        ? `${typingNames[0]} is typing…`
        : typingNames.length === 2
          ? `${typingNames[0]} and ${typingNames[1]} are typing…`
          : 'Several people are typing…'

  const showJump = farFromBottom || newCount > 0 || hasNewer

  const headLabel = other ? `Open ${other.displayName}'s profile` : `Open ${title} info`
  const openHead = (e: MouseEvent<HTMLButtonElement>) => {
    if (other) openProfile(other.id, e.currentTarget)
    else if (!spectate) openPanel('info') // the info panel acts on chats you are in
  }

  const typingPeople = Object.entries(state.typing[conv.id] ?? {}).map(([uid, t]) => ({
    id: Number(uid),
    name: nameIn(conv, Number(uid), t.displayName),
    displayName: t.displayName,
  }))
  const typingLink = (p: { id: number; name: string; displayName: string }) => (
    <UserLink key={p.id} userId={p.id} name={p.displayName || p.name} testid="typing-user">
      {p.name}
    </UserLink>
  )

  return (
    <section className="chat" data-palette={conv.theme || undefined} data-testid="chat-root">
      <ConnectionBanner />
      {spectate && (
        <div className="spectate-banner" role="status" data-testid="spectate-banner">
          <span className="spectate-banner-dot" aria-hidden="true" />
          <span className="spectate-banner-text">Spectating — read-only. Members can't see you.</span>
          <button type="button" className="btn small" data-testid="spectate-exit" onClick={onBack}>
            Exit
          </button>
        </div>
      )}
      <header className="chat-header" data-testid="chat-header">
        <IconButton label={spectate ? 'Exit spectating' : 'Back'} className="back-btn" onClick={onBack}>
          <Icon name="back" />
        </IconButton>
        {/* The avatar and title open "the page" for this chat: a DM opens the other person's profile card, a group,
            #general or the Suggestion box opens the info panel (same as the info button). */}
        <button
          type="button"
          className="avatar-wrap chat-head-link"
          aria-label={headLabel}
          data-testid="chat-header-avatar"
          onClick={openHead}
        >
          <Avatar name={avatar.name} color={avatar.color} url={avatar.url} size={38} />
          {other && <PresenceDot user={other} />}
        </button>
        <button
          type="button"
          className="chat-head-text chat-head-link"
          aria-label={headLabel}
          data-testid="chat-header-title"
          onClick={openHead}
        >
          <div className="chat-title">{title}</div>
          <div className="chat-sub">{subtitle}</div>
        </button>
        {!spectate && (
        <div className="chat-head-actions">
          <IconButton
            label={conv.muted ? 'Unmute notifications' : 'Mute notifications'}
            testid="mute-toggle"
            onClick={() => void actions.setMuted(conv.id, !conv.muted).catch(() => {})}
          >
            <Icon name={conv.muted ? 'bellOff' : 'bell'} />
          </IconButton>
          {conv.type === 'group' && !conv.isGlobal && (
            <IconButton label="Group settings" testid="group-settings-button" onClick={() => onGroupSettings(conv.id)}>
              <Icon name="sliders" />
            </IconButton>
          )}
          <ChatMenu conv={conv} meId={me.id} />
        </div>
        )}
      </header>
      {!spectate && <PinnedBar conv={conv} />}
      {/* ---- algo ---- Suggestion box: New (the timeline) or Top (ranked by votes); the timeline stays mounted while hidden. */}
      {conv.globalKind === 'suggestions' && <SuggestionSortBar value={suggestionSort} onChange={setSuggestionSort} />}
      {conv.globalKind === 'suggestions' && suggestionSort === 'top' && (
        <div className="messages-stage">
          <TopSuggestions key={conv.id} conv={conv} me={me} />
        </div>
      )}

      <div className="messages-stage" style={conv.globalKind === 'suggestions' && suggestionSort === 'top' ? { display: 'none' } : undefined}>
        <div
          className="messages"
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-busy={!ready || loadingOlder}
          aria-label={`Messages in ${title}`}
          tabIndex={0}
          onScroll={onScroll}
          data-testid="message-list"
        >
          {loadingOlder && <div className="loading-more">Loading earlier messages...</div>}
          {loadError && <div className="loading-more error-text">{loadError}</div>}
          {!bucket && (
            <>
              <div className="loading-more">Loading messages...</div>
              <HistorySkeleton />
            </>
          )}
          {bucket && items.length === 0 && (
            <div className="chat-empty-state">
              {spectate ? (
                <EmptyState title="No messages yet" body="New messages appear here as they are sent." />
              ) : (
                <EmptyState title="Say hi 👋" body="No messages yet. Send the first one below." />
              )}
            </div>
          )}
          {rows.map((row) => {
            if (row.kind === 'day') {
              return (
                <div key={row.key} className="day-divider">
                  <span>{row.label}</span>
                </div>
              )
            }
            if (row.kind === 'unread') return <UnreadDivider key={row.key} count={row.count} />
            if (row.msg.kind === 'system') {
              return (
                <div key={row.key} className="system-message" data-testid="system-message" data-message-id={row.msg.id}>
                  {row.msg.body}
                </div>
              )
            }
            return (
              <Fragment key={row.key}>
                <MessageItem msg={row.msg} quoted={row.msg.replyTo ? byId.get(row.msg.replyTo.id) : undefined} first={row.first} me={me} conv={conv} onReply={setReplyTo} live={isLive(row.msg)} readOnly={spectate} />
                {row.msg.id === lastOwnId && seenBy.length > 0 && <SeenByStack members={seenBy} />}
              </Fragment>
            )
          })}
        </div>
        <JumpToLatest open={showJump} count={newCount} onClick={jumpToBottom} />
      </div>

      <div className="typing-slot">
        {typingText && !spectate && (
          <div className="typing" data-testid="typing-indicator">
            {typingPeople.length === 1 ? (
              <>{typingLink(typingPeople[0])} is typing…</>
            ) : typingPeople.length === 2 ? (
              <>{typingLink(typingPeople[0])} and {typingLink(typingPeople[1])} are typing…</>
            ) : (
              typingText
            )}
            <span className="typing-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>

      {blockedOther && !spectate && <BlockedNotice userId={blockedOther.id} name={blockedOther.displayName} />}
      {spectate ? (
        <div className="spectate-composer" data-testid="spectate-readonly">
          Read-only. You are watching this chat; you cannot send messages here.
        </div>
      ) : (
      <Composer
        conversationId={conv.id}
        replyTo={replyTo ? (items.find((m) => m.id === replyTo.id) ?? replyTo) : null}
        onCancelReply={() => setReplyTo(null)}
        onSent={() => {
          setReplyTo(null)
          stickRef.current = true
          setNewCount(0)
          if (hasNewer) {
            // The sent message is not in the loaded window; reload the newest page so it shows.
            bottomOnNextRef.current = true
            actions.jumpToLatest(conv.id).catch(() => {
              bottomOnNextRef.current = false
            })
          }
        }}
      />
      )}
      {!spectate && <RepliesSheetHost conv={conv} me={me} />}
    </section>
  )
}
