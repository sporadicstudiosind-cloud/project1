import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Icon, Skeleton, Badge, cx } from '../../ds'
import { actions } from '../../actions'
import { nameIn } from '../../conv'
import { dayLabel, isSameDay } from '../../format'
import { useAppState } from '../../hooks'
import { errorMessage } from '../../api'
import { store } from '../../store'
import { useSelection } from '../../selection'
import type { Conversation, Member, Message } from '../../types'
import { UserLink } from '../../components/UserLink'
import { SeenByStack } from '../../components/SeenByStack'
import { fetchSeen } from '../shell/folders'
import { viewAsActive } from '../../viewAs'
import { BlockedNotice } from '../../components/ChatMenu'
import { ConnectionBanner } from '../../components/chat/ConnectionBanner'
import { RepliesSheetHost } from '../../components/chat/RepliesSheet'
import { SelectionBar } from '../../components/chat/SelectionBar'
import { SuggestionSortBar, TopSuggestions, type SuggestionSort } from '../../components/chat/TopSuggestions'
import { EmptyGroupInvite } from '../shell/GroupCrew'
import { ChatNudge } from '../shell/Nudge'
import { Composer } from './Composer'
import { MessageRow, isSimple, type Position } from './MessageRow'
import { tokensFor } from '../themes'
import { useResolvedTheme } from '../../theme'
import './chat.css'

const GROUP_GAP_MS = 5 * 60 * 1000
/* Scrolling, rebuilt (one model on every device):
   The list is a bottom-anchored scroller (flex column-reverse, scroll anchoring off). The browser measures offsets
   from the bottom, so loading older messages above, images growing above, or rows rendering late never move what
   you are looking at, and the code never writes scrollTop while you scroll. scrollTop is 0 at the bottom and
   negative going up. Every loaded message is rendered; rows off screen are skipped by content-visibility. The only
   times the code moves the list: opening a chat (already at the bottom), sending, "jump to latest", jumps to a
   message, and keeping your place when a new message arrives while you are scrolled up. */
const JUMP_BUTTON_PX = 300
const PREFETCH_TOP_PX = 1400
/** How close to the very bottom counts as "at the bottom" (rounding on zoomed / high-DPI screens). */
const STICK_PX = 4
const fromBottom = (el: HTMLElement) => Math.max(0, -el.scrollTop)
const fromTop = (el: HTMLElement) => el.scrollHeight - el.clientHeight + el.scrollTop
const JUMP_FLASH_MS = 1600

type Unit =
  | { key: string; kind: 'day'; label: string }
  | { key: string; kind: 'unread'; count: number }
  | { key: string; kind: 'system'; msg: Message }
  | { key: string; kind: 'cluster'; msgs: Message[] }

function firstUnreadId(items: Message[], readUpTo: number | undefined, unreadCount: number): number | null {
  if (!readUpTo || unreadCount <= 0) return null
  return items.find((m) => m.id > readUpTo)?.id ?? null
}

function buildUnits(items: Message[], unreadId: number | null, unreadCount: number): Unit[] {
  const units: Unit[] = []
  let cur: Extract<Unit, { kind: 'cluster' }> | null = null
  items.forEach((m, i) => {
    const prev = items[i - 1]
    const newDay = !prev || !isSameDay(prev.createdAt, m.createdAt)
    if (newDay) { units.push({ key: `d-${m.id}`, kind: 'day', label: dayLabel(m.createdAt) }); cur = null }
    if (m.id === unreadId) { units.push({ key: `u-${m.id}`, kind: 'unread', count: unreadCount }); cur = null }
    if (m.kind === 'system') { units.push({ key: `s-${m.id}`, kind: 'system', msg: m }); cur = null; return }
    const sameCluster = cur && prev && prev.userId === m.userId && (prev.kind ?? 'user') === 'user' && m.createdAt - prev.createdAt <= GROUP_GAP_MS
    if (sameCluster && cur) cur.msgs.push(m)
    else { cur = { key: `c-${m.id}`, kind: 'cluster', msgs: [m] }; units.push(cur) }
  })
  return units
}


function positionOf(i: number, n: number): Position {
  if (n === 1) return 'single'
  return i === 0 ? 'first' : i === n - 1 ? 'last' : 'middle'
}

function HistorySkeleton() {
  const widths = [240, 180, 300, 200, 260]
  return (
    <div className="nx-skel" aria-hidden="true" data-testid="history-skeleton">
      {widths.map((w, i) => (
        <div key={i} className={cx('nx-skel-row', i % 2 === 1 && 'nx-skel-row--me')}>
          {i % 2 === 0 && <Skeleton circle width={32} height={32} />}
          <Skeleton width={w} height={44} />
        </div>
      ))}
    </div>
  )
}

export function ChatPane({ conversationId }: { conversationId: string | number }) {
  const id = Number(conversationId)
  const state = useAppState()
  // In view-as the target's chats are in the store too, but they must still open read-only through spectate.
  const spectating = state.spectate?.conversation.id === id && (!state.conversations[id] || viewAsActive())
  const conv: Conversation | undefined = state.conversations[id] ?? (state.spectate?.conversation.id === id ? state.spectate.conversation : undefined)
  const me = state.me

  // Load the conversation the same way 1.4 does: open it (loads the newest page once, marks it read).
  useEffect(() => {
    if (spectating) return
    if (!store.getState().conversations[id]) void actions.fetchConversation(id).catch(() => {})
    if (store.getState().activeId !== id) void actions.openConversation(id)
  }, [id, spectating])

  if (!conv || !me) {
    return (
      <section className="nx-chat" data-testid="chat-root"><HistorySkeleton /></section>
    )
  }
  return <ChatPaneInner key={id} conv={conv} readOnly={spectating} />
}

function ChatPaneInner({ conv, readOnly }: { conv: Conversation; readOnly: boolean }) {
  const state = useAppState()
  const me = state.me!
  const bucket = state.messages[conv.id]
  const items = useMemo(() => bucket?.items ?? [], [bucket])
  const hasMore = bucket?.hasMore ?? false
  const hasNewer = bucket?.hasNewer ?? false
  const selectingHere = useSelection().convId === conv.id
  const readAnchor = state.unreadAnchor[conv.id]
  const unreadCount = readAnchor?.count ?? 0
  const unreadId = useMemo(() => firstUnreadId(items, readAnchor?.messageId, unreadCount), [items, readAnchor, unreadCount])
  const units = useMemo(() => buildUnits(items, unreadId, unreadCount), [items, unreadId, unreadCount])
  const byId = useMemo(() => new Map(items.map((m) => [m.id, m])), [items])
  const lastOwnId = items.findLast((m) => m.userId === me.id)?.id
  const memberSeen = lastOwnId === undefined ? [] : conv.members.filter((m) => m.id !== me.id && m.lastReadMessageId >= lastOwnId)
  // #general has no member list in its payload: ask the server who has read my latest message (refreshes every 15s).
  const big = conv.globalKind === 'general'
  const [bigSeen, setBigSeen] = useState<{ id?: number; users: Member[]; count: number }>({ users: [], count: 0 })
  useEffect(() => {
    if (!big || lastOwnId === undefined || lastOwnId < 0) return
    let dead = false
    const load = () => { if (document.visibilityState === 'visible') void fetchSeen(conv.id, lastOwnId).then((r) => { if (!dead) setBigSeen({ id: lastOwnId, users: r.users as Member[], count: r.count }) }).catch(() => {}) }
    load()
    const t = window.setInterval(load, 15_000)
    return () => { dead = true; window.clearInterval(t) }
  }, [big, conv.id, lastOwnId])
  const seenBy = big ? (bigSeen.id === lastOwnId ? bigSeen.users : []) : memberSeen
  const seenTotal = big && bigSeen.id === lastOwnId ? bigSeen.count : undefined

  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [suggestionSort, setSuggestionSort] = useState<SuggestionSort>('new')
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [farFromBottom, setFarFromBottom] = useState(false)
  const [newCount, setNewCount] = useState(0)
  const [ready, setReady] = useState(false)
  const [unreadAbove, setUnreadAbove] = useState(false)
  const [jumpFlash, setJumpFlash] = useState<number | null>(null)
  const [pinIndex, setPinIndex] = useState(0)

  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const loadingRef = useRef(false)
  const handledJumpRef = useRef(0)
  const bottomOnNextRef = useRef(false)
  const latestIdRef = useRef<number | undefined>(conv.lastMessage?.id)
  const settleRef = useRef<{ lastId: number } | null>(null)
  const heightRef = useRef(0)
  const lastIdRef = useRef<number | undefined>(undefined)
  const spyRaf = useRef(0)

  const lastId = items.at(-1)?.id
  const lastUserId = items.at(-1)?.userId
  // Identity of the newest row that survives the pending -> confirmed swap (same clientId), so a send glides once.
  const lastKey = items.length ? (items.at(-1)!.clientId ?? String(items.at(-1)!.id)) : undefined
  const lastKeyRef = useRef<string | undefined>(undefined)
  const innerRef = useRef<HTMLDivElement>(null)
  const innerHRef = useRef(0)
  const latestId = conv.lastMessage?.id
  const latestIsMine = conv.lastMessage?.userId === me.id

  const liveFloor = settleRef.current?.lastId ?? Infinity
  const animateLive = items.reduce((n, m) => (m.id > liveFloor ? n + 1 : n), 0) <= 4
  const isLive = (m: Message) => m.id < 0 || (animateLive && m.id > liveFloor)

  const toBottom = (smooth = false) => {
    const el = scrollRef.current
    if (!el) return
    atBottomRef.current = true
    if (smooth) el.scrollTo({ top: 0, behavior: 'smooth' }); else el.scrollTop = 0
    setNewCount(0); setFarFromBottom(false)
  }

  // Runs after every render, before paint: the only place the list position is ever adjusted.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (bucket && !ready) setReady(true) // a bottom-anchored list opens at the newest message by itself
    const grew = el.scrollHeight - heightRef.current
    if (lastId !== lastIdRef.current) {
      const prev = lastIdRef.current
      lastIdRef.current = lastId
      const appended = prev !== undefined && lastId !== undefined && lastId > prev
      const mine = appended && lastUserId === me.id
      if (mine || bottomOnNextRef.current) { bottomOnNextRef.current = false; toBottom() }
      else if (appended && !atBottomRef.current && grew > 0) {
        // Scrolled up and a new message landed at the bottom: keep what you are reading exactly where it is.
        el.scrollTop -= grew
      }
    }
    // iMessage-style send: my new bubble rises from the composer while the rest of the thread glides up to make room.
    if (lastKey !== lastKeyRef.current) {
      const prevKey = lastKeyRef.current
      lastKeyRef.current = lastKey
      const inner = innerRef.current
      const calm = document.querySelector('[data-motion="lite"]') || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
      // Measure the thread itself: in a short chat the scroll height does not change, but the content still does.
      const added = inner ? inner.offsetHeight - innerHRef.current : 0
      if (prevKey !== undefined && lastUserId === me.id && added > 0 && added < el.clientHeight && inner && !calm) {
        if (el.scrollTop !== 0) toBottom()
        inner.animate([{ transform: `translateY(${added}px)` }, { transform: 'none' }], { duration: 400, easing: 'cubic-bezier(.22,.9,.3,1.04)' })
      }
    }
    heightRef.current = el.scrollHeight
    innerHRef.current = innerRef.current?.offsetHeight ?? 0
  })

  useLayoutEffect(() => {
    if (!ready) return
    settleRef.current = { lastId: items.findLast((m) => m.id > 0)?.id ?? 0 }
  }, [lastId, items, ready])

  // Jump requests (search, pins, quotes, links, jump to date): centre the message, then flash it.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const jump = state.jump
    if (!el || !jump || jump.conversationId !== conv.id || jump.seq === handledJumpRef.current) return
    const node = el.querySelector<HTMLElement>(`[data-message-id="${jump.messageId}"]`)
    if (!node) return // not loaded yet; this runs again when the page arrives
    handledJumpRef.current = jump.seq
    store.dispatch({ type: 'jumpDone', seq: jump.seq })
    setReady(true)
    atBottomRef.current = false
    node.scrollIntoView({ block: 'center' })
    setJumpFlash(jump.messageId)
    const t = window.setTimeout(() => setJumpFlash(null), JUMP_FLASH_MS)
    return () => window.clearTimeout(t)
  }, [state.jump, items, conv.id])

  // New-arrival count while scrolled up.
  useLayoutEffect(() => {
    if (latestId === undefined || latestId === latestIdRef.current) return
    latestIdRef.current = latestId
    if (latestIsMine) return
    if (!atBottomRef.current) setNewCount((n) => n + 1)
  }, [latestId, latestIsMine])

  const fetchOlder = async () => {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoadingOlder(true)
    setLoadError(null)
    try {
      await actions.loadOlder(conv.id) // prepending above never moves the view in a bottom-anchored list
    } catch (err) {
      setLoadError(errorMessage(err))
    } finally {
      loadingRef.current = false
      setLoadingOlder(false)
    }
  }

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const distance = fromBottom(el)
    atBottomRef.current = distance <= STICK_PX
    setFarFromBottom(distance > JUMP_BUTTON_PX)
    if (atBottomRef.current) setNewCount(0)
    if (fromTop(el) < PREFETCH_TOP_PX && hasMore && !loadingRef.current && ready) void fetchOlder()
    if (!spyRaf.current) spyRaf.current = requestAnimationFrame(() => {
      spyRaf.current = 0
      const div = el.querySelector<HTMLElement>('[data-unread-divider]')
      setUnreadAbove(!!div && div.getBoundingClientRect().bottom < el.getBoundingClientRect().top)
    })
  }
  useEffect(() => () => cancelAnimationFrame(spyRaf.current), [])

  const jumpToBottom = () => {
    setNewCount(0)
    if (hasNewer) {
      // Viewing an older window (after a jump): load the newest page, then land on the bottom.
      bottomOnNextRef.current = true
      actions.jumpToLatest(conv.id).catch(() => { bottomOnNextRef.current = false })
      return
    }
    toBottom(true)
  }

  // Is the "new messages" divider above the screen? (Checked on open and while scrolling.)
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !ready) return
    const div = el.querySelector<HTMLElement>('[data-unread-divider]')
    setUnreadAbove(!!div && div.getBoundingClientRect().bottom < el.getBoundingClientRect().top)
  }, [ready, unreadId])
  const jumpToUnread = () => {
    const div = scrollRef.current?.querySelector<HTMLElement>('[data-unread-divider]')
    if (!div) return
    atBottomRef.current = false
    div.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const typingPeople = Object.entries(state.typing[conv.id] ?? {}).map(([uid, t]) => ({ id: Number(uid), name: nameIn(conv, Number(uid), t.displayName), displayName: t.displayName }))
  const typingLink = (p: { id: number; name: string; displayName: string }) => (
    <UserLink key={p.id} userId={p.id} name={p.displayName || p.name} testid="typing-user">{p.name}</UserLink>
  )
  const other = conv.type === 'dm' ? conv.members.find((m) => m.id !== me.id) : undefined
  const blockedOther = other && state.blockedIds.includes(other.id) ? other : undefined
  const showJump = farFromBottom || newCount > 0 || hasNewer

  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted)
  const pin = pins.length ? pins[pinIndex % pins.length] : null

  const renderCluster = (u: Extract<Unit, { kind: 'cluster' }>): ReactNode => {
    const n = u.msgs.length
    const rowFor = (m: Message, i: number, gooIndex?: number) => (
      <MessageRow key={m.clientId ? `c-${m.clientId}` : m.id < 0 ? `p-${m.id}` : m.id} msg={m} first={i === 0} position={positionOf(i, n)} me={me} conv={conv} onReply={setReplyTo}
        quoted={m.replyTo ? byId.get(m.replyTo.id) : undefined} live={isLive(m)} jump={jumpFlash === m.id} readOnly={readOnly} gooIndex={gooIndex} />
    )
    const out: ReactNode[] = []
    let i = 0
    while (i < n) {
      if (isSimple(u.msgs[i])) {
        let j = i
        while (j + 1 < n && isSimple(u.msgs[j + 1])) j++
        if (j > i) {
          const run: ReactNode[] = []
          for (let k = i; k <= j; k++) run.push(rowFor(u.msgs[k], k))
          out.push(<div className="nx-run" key={`g-${u.msgs[i].id}`}>{run}</div>)
          i = j + 1
          continue
        }
      }
      out.push(rowFor(u.msgs[i], i))
      i++
    }
    return (
      <div className="nx-cluster">
        <div className="nx-stack">{out}</div>
        {lastOwnId !== undefined && u.msgs.some((m) => m.id === lastOwnId) && seenBy.length > 0 && <SeenByStack members={seenBy} total={seenTotal} />}
      </div>
    )
  }

  // Per-chat theme override (set from the chat menu): repaint this chat with that theme's 1.5 tokens.
  const scheme = useResolvedTheme()
  const chatTokens = useMemo(() => (conv.theme ? (tokensFor(conv.theme, scheme) as React.CSSProperties) : undefined), [conv.theme, scheme])
  return (
    <section className="nx-chat" data-palette={conv.theme || undefined} data-testid="chat-root" style={chatTokens}>
      <ConnectionBanner />
      {readOnly && (
        <div className="nx-banner nx-spectate" role="status" data-testid="spectate-banner">
          <span className="nx-grow">Spectating: read-only. Members can't see you.</span>
          <Button size="sm" variant="secondary" data-testid="spectate-exit" onClick={() => store.dispatch({ type: 'spectateEnd' })}>Exit</Button>
        </div>
      )}
      {!readOnly && pin && (
        <div className="nx-pinned ds-glass" data-testid="pinned-bar" role="button" tabIndex={0} title="Jump to pinned message"
          onClick={() => { setPinIndex((i) => (i + 1) % pins.length); actions.jumpTo(conv.id, pin.id).catch(() => {}) }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPinIndex((i) => (i + 1) % pins.length); actions.jumpTo(conv.id, pin.id).catch(() => {}) } }}>
          <Icon name="pin" size={14} />
          <span className="nx-pinned-text"><strong>Pinned{pins.length > 1 ? ` ${(pinIndex % pins.length) + 1} of ${pins.length}` : ''}</strong>{' '}
            <UserLink userId={pin.author.id} name={pin.author.displayName} className="nx-typing-user" testid="pinned-bar-author">{pin.author.displayName}:</UserLink>{' '}
            {pin.body || pin.attachment?.name || 'Pinned message'}</span>
        </div>
      )}
      {conv.globalKind === 'suggestions' && <SuggestionSortBar value={suggestionSort} onChange={setSuggestionSort} />}
      {conv.globalKind === 'suggestions' && suggestionSort === 'top' && <div className="nx-stage"><TopSuggestions key={conv.id} conv={conv} me={me} /></div>}

      <div className="nx-stage" style={conv.globalKind === 'suggestions' && suggestionSort === 'top' ? { display: 'none' } : undefined}>
        <div
          className="nx-list"
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-busy={!ready || loadingOlder}
          aria-label="Messages"
          tabIndex={0}
          onScroll={onScroll}
          data-testid="message-list"
          style={{ opacity: ready || !bucket ? 1 : 0 }}
        >
          <div className="nx-list-inner" ref={innerRef}>
          {hasMore && bucket && (
            <div className="nx-more-older">
              {loadingOlder ? 'Loading earlier messages...' : <Button size="sm" variant="ghost" data-testid="load-older" onClick={() => void fetchOlder()}>Load older messages</Button>}
            </div>
          )}
          {loadError && <div className="nx-more-older nx-error-text">{loadError}</div>}
          {!bucket && <><div className="nx-more-older">Loading messages...</div><HistorySkeleton /></>}
          {bucket && items.length === 0 && (
            <div className="nx-empty">
              <strong>{readOnly ? 'No messages yet' : 'Say hi 👋'}</strong>
              <span>{readOnly ? 'New messages appear here as they are sent.' : 'No messages yet. Send the first one below.'}</span>
              {!readOnly && conv.type === 'group' && !conv.isGlobal && !viewAsActive() && <EmptyGroupInvite conv={conv} />}
            </div>
          )}
          {units.map((u) => (
            <div key={u.key} data-ukey={u.key} className="nx-unit">
              {u.kind === 'day' && <div className="nx-day"><span>{u.label}</span></div>}
              {u.kind === 'unread' && <div className="nx-unread" role="separator" data-unread-divider data-testid="unread-divider">{u.count > 1 ? `${u.count} new messages` : 'New messages'}</div>}
              {u.kind === 'system' && <div className="nx-system" data-testid="system-message" data-message-id={u.msg.id}>{u.msg.body}</div>}
              {u.kind === 'cluster' && <Fragment>{renderCluster(u)}</Fragment>}
            </div>
          ))}
          </div>
        </div>
        <div className="nx-pills nx-pills--top">
          {unreadAbove && !showJump && (
            <Button size="sm" className="nx-pill" data-testid="jump-to-unread" onClick={jumpToUnread}>
              <Badge kind="unread" max={99}>{unreadCount}</Badge> Jump to first unread
            </Button>
          )}
        </div>
        <div className="nx-pills">
          {showJump && (
            <Button size="sm" className="nx-pill" data-testid="jump-to-latest" aria-label={newCount > 0 ? `${newCount} new ${newCount === 1 ? 'message' : 'messages'}, jump to latest` : 'Jump to latest'} onClick={jumpToBottom}
              icon={newCount > 0 ? <Badge kind="mention" max={99}>{newCount}</Badge> : undefined}>
              {newCount > 0 ? 'New messages' : 'Latest'} ↓
            </Button>
          )}
        </div>
      </div>

      <div className="nx-typing">
        {typingPeople.length > 0 && !readOnly && (
          <span data-testid="typing-indicator" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            {typingPeople.length === 1 ? <>{typingLink(typingPeople[0])} is typing…</>
              : typingPeople.length === 2 ? <>{typingLink(typingPeople[0])} and {typingLink(typingPeople[1])} are typing…</>
                : 'Several people are typing…'}
            <span className="nx-dots" aria-hidden="true"><i /><i /><i /></span>
          </span>
        )}
      </div>

      {blockedOther && !readOnly && <BlockedNotice userId={blockedOther.id} name={blockedOther.displayName} />}
      {selectingHere ? (
        <div className="nx-selbar"><SelectionBar convId={conv.id} items={items} me={me} staffOnly={readOnly} /></div>
      ) : readOnly ? (
        <div className="nx-banner" data-testid="spectate-readonly">Read-only. You are watching this chat; you cannot send messages here.</div>
      ) : (
        <>
        {!viewAsActive() && <ChatNudge conv={conv} meId={me.id} />}
        <Composer
          conversationId={conv.id}
          replyTo={replyTo ? (items.find((m) => m.id === replyTo.id) ?? replyTo) : null}
          onCancelReply={() => setReplyTo(null)}
          onSent={() => {
            setReplyTo(null)
            setNewCount(0)
            if (hasNewer) {
              bottomOnNextRef.current = true
              actions.jumpToLatest(conv.id).catch(() => { bottomOnNextRef.current = false })
            }
          }}
        />
        </>
      )}
      {!readOnly && <RepliesSheetHost conv={conv} me={me} />}
    </section>
  )
}
