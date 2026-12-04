import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Icon, Skeleton, Badge, cx } from '../../ds'
import { actions } from '../../actions'
import { nameIn } from '../../conv'
import { dayLabel, isSameDay } from '../../format'
import { useAppState } from '../../hooks'
import { errorMessage } from '../../api'
import { store } from '../../store'
import { useSelection } from '../../selection'
import type { Conversation, Message } from '../../types'
import { UserLink } from '../../components/UserLink'
import { SeenByStack } from '../../components/SeenByStack'
import { BlockedNotice } from '../../components/ChatMenu'
import { ConnectionBanner } from '../../components/chat/ConnectionBanner'
import { RepliesSheetHost } from '../../components/chat/RepliesSheet'
import { SelectionBar } from '../../components/chat/SelectionBar'
import { SuggestionSortBar, TopSuggestions, type SuggestionSort } from '../../components/chat/TopSuggestions'
import { Composer } from './Composer'
import { MessageRow, isSimple, type Position } from './MessageRow'
import { tokensFor } from '../themes'
import { useResolvedTheme } from '../../theme'
import './chat.css'

const GROUP_GAP_MS = 5 * 60 * 1000
const NEAR_TOP_PX = 160
const JUMP_BUTTON_PX = 300
const OVERSCAN_PX = 700
/** Touch screens render every loaded message: iOS stops momentum scrolling whenever scrollTop is set mid-flight,
 *  and the windowed list has to set it each time it measures a message coming into view. */
const NO_WINDOW = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
/** On touch screens the list is bottom-anchored (flex column-reverse): the browser itself keeps your place when older
 *  messages load or images above you grow, so the code never has to set scrollTop mid-gesture (iOS Safari has no
 *  native scroll anchoring and stops momentum whenever scrollTop is written). In this mode scrollTop is 0 at the
 *  bottom and negative going up, so scroll positions go through these helpers. */
const REV = NO_WINDOW
const fromTop = (el: HTMLElement) => (REV ? el.scrollTop + el.scrollHeight - el.clientHeight : el.scrollTop)
const topToScroll = (el: HTMLElement, v: number) => (REV ? v - (el.scrollHeight - el.clientHeight) : v)
const fromBottom = (el: HTMLElement) => (REV ? -el.scrollTop : el.scrollHeight - el.scrollTop - el.clientHeight)
const PREFETCH_TOP_PX = NO_WINDOW ? 1400 : NEAR_TOP_PX
const JUMP_FLASH_MS = 1600
/** How close to the very bottom counts as "at the bottom" (rounding on zoomed / high-DPI screens). */
const STICK_PX = 4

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

function estimate(u: Unit): number {
  switch (u.kind) {
    case 'day': return 52
    case 'unread': return 44
    case 'system': return 36
    default: return 30 + u.msgs.length * 54
  }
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
  const spectating = state.spectate?.conversation.id === id && !state.conversations[id]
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
  const seenBy = lastOwnId === undefined ? [] : conv.members.filter((m) => m.id !== me.id && m.lastReadMessageId >= lastOwnId)

  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [suggestionSort, setSuggestionSort] = useState<SuggestionSort>('new')
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [farFromBottom, setFarFromBottom] = useState(false)
  const [newCount, setNewCount] = useState(0)
  const [ready, setReady] = useState(false)
  const [scrollTop, setScrollTop] = useState(1e9)
  const [viewH, setViewH] = useState(800)
  const [, setVersion] = useState(0)
  const [jumpFlash, setJumpFlash] = useState<number | null>(null)
  const [pinIndex, setPinIndex] = useState(0)

  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const pinHeightRef = useRef(0)
  const loadingRef = useRef(false)
  const positionedRef = useRef(false)
  const handledJumpRef = useRef(0)
  const bottomOnNextRef = useRef(false)
  const latestIdRef = useRef<number | undefined>(conv.lastMessage?.id)
  const anchorRef = useRef<{ msgId: number; rel: number; firstId: number | undefined } | null>(null)
  const settleRef = useRef<{ lastId: number } | null>(null)
  const heights = useRef(new Map<string, number>())
  const offsetsRef = useRef<number[]>([0])
  const keyIndexRef = useRef(new Map<string, number>())
  const roRef = useRef<ResizeObserver | null>(null)
  const rafRef = useRef(0)
  const scrollRaf = useRef(0)
  const unitsRef = useRef<Unit[]>([])
  const lastSeenIdRef = useRef<number | undefined>(undefined)

  // ---- geometry ----
  // Offsets are recomputed every render (cheap O(n)); measured heights live in a ref.
  const exact = (() => {
    const out = new Array<number>(units.length + 1)
    let acc = 0
    for (let i = 0; i < units.length; i++) { out[i] = acc; acc += heights.current.get(units[i].key) ?? estimate(units[i]) }
    out[units.length] = acc
    return out
  })()
  offsetsRef.current = exact
  keyIndexRef.current = new Map(units.map((u, i) => [u.key, i]))
  unitsRef.current = units
  const total = exact[units.length]
  const maxTop = Math.max(0, total - viewH)
  const top = Math.min(scrollTop, maxTop)
  let start = 0
  let end = Math.max(0, units.length - 1)
  if (!NO_WINDOW) {
    while (start < units.length - 1 && exact[start + 1] < top - OVERSCAN_PX) start++
    end = start
    while (end < units.length - 1 && exact[end + 1] < top + viewH + OVERSCAN_PX) end++
  }
  const slice = units.slice(start, end + 1)
  const padTop = exact[start] ?? 0
  const padBottom = Math.max(0, total - (exact[end + 1] ?? total))

  const unitIndexOfMsg = useCallback((msgId: number): number => {
    for (let i = 0; i < units.length; i++) {
      const u = units[i]
      if (u.kind === 'cluster' ? u.msgs.some((m) => m.id === msgId) : u.kind === 'system' && u.msg.id === msgId) return i
    }
    return -1
  }, [units])

  const bump = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; setVersion((v) => v + 1) })
  }, [])

  // Measure rendered units.
  useEffect(() => {
    const ro = new ResizeObserver((entries) => {
      const el = scrollRef.current
      let changed = false
      for (const e of entries) {
        const key = (e.target as HTMLElement).dataset.ukey
        if (!key) continue
        const h = (e.target as HTMLElement).offsetHeight
        const idx = keyIndexRef.current.get(key)
        const u = idx !== undefined ? unitsRef.current[idx] : undefined
        // First measurement replaces the estimate the layout used, so compare against that.
        const prev = heights.current.get(key) ?? (u ? estimate(u) : 0)
        heights.current.set(key, h)
        if (Math.abs(h - prev) < 0.5) continue
        changed = true
        // Keep the viewport still when a unit above it changes size (first paint while scrolling up,
        // images loading, edits). Without this, estimate errors shove the list back down.
        if (!REV && el && idx !== undefined && !stickRef.current && offsetsRef.current[idx] + prev <= el.scrollTop + 1) el.scrollTop += h - prev
      }
      if (changed) bump()
    })
    roRef.current = ro
    scrollRef.current?.querySelectorAll('[data-ukey]').forEach((n) => ro.observe(n))
    return () => ro.disconnect()
  }, [bump])
  const measureRef = useCallback((el: HTMLDivElement | null) => { if (el) roRef.current?.observe(el) }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const h = el.clientHeight
    if (h && h !== viewH) setViewH(h)
  })
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const firstId = items[0]?.id
  const lastId = items.at(-1)?.id
  const lastUserId = items.at(-1)?.userId
  const latestId = conv.lastMessage?.id
  const latestIsMine = conv.lastMessage?.userId === me.id

  const liveFloor = settleRef.current?.lastId ?? Infinity
  const animateLive = items.reduce((n, m) => (m.id > liveFloor ? n + 1 : n), 0) <= 4
  const isLive = (m: Message) => m.id < 0 || (animateLive && m.id > liveFloor)

  const scrollToBottom = () => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = REV ? 0 : el.scrollHeight
    setScrollTop(fromTop(el))
  }

  // Pin to newest / hold position on prepend.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const pending = anchorRef.current
    if (pending) {
      const idx = unitIndexOfMsg(pending.msgId)
      // Correct once, when the older page has actually been prepended. (Correcting on every render while the
      // page was loading pinned the list in place, so you could not scroll up near the top.)
      if (firstId === pending.firstId) { if (!loadingRef.current) anchorRef.current = null; return }
      if (idx >= 0 && firstId !== undefined) {
        const target = exact[idx] - pending.rel
        if (Math.abs(el.scrollTop - target) > 1) { el.scrollTop = target; setScrollTop(target) }
      }
      anchorRef.current = null
      return
    }
    if (!positionedRef.current) {
      if (!bucket) return
      positionedRef.current = true
      stickRef.current = true
      scrollToBottom()
      requestAnimationFrame(() => { scrollToBottom(); setReady(true) })
      return
    }
    // Only a *new* message of mine pulls the list down. (This used to fire on every render whenever the newest
    // message was mine, so any re-render while scrolling up snapped back to the bottom.)
    const ownNewest = lastUserId !== undefined && lastUserId === me.id && lastId !== undefined && lastId !== lastSeenIdRef.current
    lastSeenIdRef.current = lastId
    // Explicit pulls (my own new message, a jump to latest) always go to the bottom.
    // Otherwise only re-pin when the content actually grew: writing scrollTop on every render while you were still
    // near the bottom snapped the first part of each upward flick back down (and stops iOS momentum).
    // The touch list is bottom-anchored, so it stays pinned by itself and never needs that write.
    const grew = el.scrollHeight !== pinHeightRef.current
    if (ownNewest || bottomOnNextRef.current || (stickRef.current && !REV && grew)) {
      bottomOnNextRef.current = false
      stickRef.current = true
      scrollToBottom()
      setNewCount(0)
    }
    pinHeightRef.current = el.scrollHeight
  })

  useLayoutEffect(() => {
    if (!positionedRef.current) return
    settleRef.current = { lastId: items.findLast((m) => m.id > 0)?.id ?? 0 }
  }, [lastId, items])

  // Jump requests (search, pins, quotes, links): scroll the target in, then flash it.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const jump = state.jump
    if (!el || !jump || jump.conversationId !== conv.id || jump.seq === handledJumpRef.current) return
    const idx = unitIndexOfMsg(jump.messageId)
    if (idx < 0) return
    handledJumpRef.current = jump.seq
    store.dispatch({ type: 'jumpDone', seq: jump.seq })
    positionedRef.current = true
    setReady(true)
    stickRef.current = false
    const target = Math.max(0, exact[idx] + (exact[idx + 1] - exact[idx]) / 2 - el.clientHeight / 2)
    el.scrollTop = topToScroll(el, target)
    setScrollTop(target)
    setJumpFlash(jump.messageId)
    // Re-centre once real heights are measured.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const node = el.querySelector<HTMLElement>(`[data-message-id="${jump.messageId}"]`)
      if (!node) return
      const box = el.getBoundingClientRect()
      const line = node.getBoundingClientRect()
      el.scrollTop += line.top - box.top - (el.clientHeight - line.height) / 2
    }))
    const t = window.setTimeout(() => setJumpFlash(null), JUMP_FLASH_MS)
    return () => window.clearTimeout(t)
  }, [state.jump, items, conv.id, unitIndexOfMsg])

  // New-arrival count while scrolled up.
  useLayoutEffect(() => {
    if (latestId === undefined || latestId === latestIdRef.current) return
    latestIdRef.current = latestId
    if (latestIsMine) return
    if (!stickRef.current) setNewCount((n) => n + 1)
  }, [latestId, latestIsMine])

  const fetchOlder = async () => {
    const el = scrollRef.current
    if (!el || loadingRef.current) return
    loadingRef.current = true
    setLoadingOlder(true)
    setLoadError(null)
    // Anchor on the first message in view so the list does not jump when older pages are prepended.
    const topNow = el.scrollTop
    const idx = Math.min(units.length - 1, Math.max(0, exact.findIndex((o) => o > topNow) - 1))
    const u = units[idx]
    const anchorMsg = u?.kind === 'cluster' ? u.msgs[0].id : u?.kind === 'system' ? u.msg.id : units.slice(idx).find((x) => x.kind === 'cluster')?.kind === 'cluster' ? (units.slice(idx).find((x) => x.kind === 'cluster') as Extract<Unit, { kind: 'cluster' }>).msgs[0].id : firstId
    if (!REV && anchorMsg !== undefined) anchorRef.current = { msgId: anchorMsg, rel: (exact[unitIndexOfMsg(anchorMsg)] ?? 0) - topNow, firstId }
    try {
      await actions.loadOlder(conv.id)
    } catch (err) {
      anchorRef.current = null
      setLoadError(errorMessage(err))
    } finally {
      loadingRef.current = false
      setLoadingOlder(false)
      requestAnimationFrame(() => { anchorRef.current = null })
    }
  }

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const distance = fromBottom(el)
    // Stuck to the bottom only when really at it. (With an 80px zone, a small scroll up stayed "stuck", so the next
    // re-measure or new message pulled you back down.) Leaving is also caught earlier by the wheel/touch handlers.
    stickRef.current = distance <= STICK_PX
    // Still waiting for older messages: keep the anchor in step with where the reader has scrolled to.
    const a = anchorRef.current
    if (a && a.firstId === firstId) { const i = unitIndexOfMsg(a.msgId); if (i >= 0) a.rel = (exact[i] ?? 0) - el.scrollTop }
    setFarFromBottom(distance > JUMP_BUTTON_PX)
    if (stickRef.current) setNewCount(0)
    if (!NO_WINDOW && !scrollRaf.current) scrollRaf.current = requestAnimationFrame(() => { scrollRaf.current = 0; setScrollTop(el.scrollTop) })
    if (fromTop(el) < PREFETCH_TOP_PX && hasMore && !loadingRef.current && positionedRef.current) void fetchOlder()
  }
  useEffect(() => () => { cancelAnimationFrame(rafRef.current); cancelAnimationFrame(scrollRaf.current) }, [])

  const jumpToBottom = () => {
    stickRef.current = true
    setNewCount(0)
    if (hasNewer) {
      bottomOnNextRef.current = true
      actions.jumpToLatest(conv.id).catch(() => { bottomOnNextRef.current = false })
      return
    }
    scrollRef.current?.scrollTo({ top: REV ? 0 : scrollRef.current.scrollHeight, behavior: 'smooth' })
  }

  const unreadIdx = units.findIndex((u) => u.kind === 'unread')
  const unreadAbove = unreadIdx >= 0 && exact[unreadIdx] < top - 40 && !!unreadId
  const jumpToUnread = () => {
    const el = scrollRef.current
    if (!el || unreadIdx < 0) return
    stickRef.current = false
    const target = Math.max(0, exact[unreadIdx] - 24)
    el.scrollTo({ top: topToScroll(el, target), behavior: 'smooth' })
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
      <MessageRow key={m.id < 0 ? `p-${m.clientId ?? m.id}` : m.id} msg={m} first={i === 0} position={positionOf(i, n)} me={me} conv={conv} onReply={setReplyTo}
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
        {lastOwnId !== undefined && u.msgs.some((m) => m.id === lastOwnId) && seenBy.length > 0 && <SeenByStack members={seenBy} />}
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
          onWheel={(e) => { if (e.deltaY < 0) stickRef.current = false }}
          onTouchMove={() => { const el = scrollRef.current; if (el && fromBottom(el) > STICK_PX) stickRef.current = false }}
          onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') stickRef.current = false }}
          data-testid="message-list"
          style={{ opacity: ready || !bucket ? 1 : 0, ...(REV ? { display: 'flex', flexDirection: 'column-reverse' } : null) }}
        >
          <div className="nx-list-inner">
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
            </div>
          )}
          <div style={{ height: padTop }} aria-hidden="true" />
          {slice.map((u) => (
            <div key={u.key} data-ukey={u.key} ref={measureRef} className="nx-unit">
              {u.kind === 'day' && <div className="nx-day"><span>{u.label}</span></div>}
              {u.kind === 'unread' && <div className="nx-unread" role="separator" data-unread-divider data-testid="unread-divider">{u.count > 1 ? `${u.count} new messages` : 'New messages'}</div>}
              {u.kind === 'system' && <div className="nx-system" data-testid="system-message" data-message-id={u.msg.id}>{u.msg.body}</div>}
              {u.kind === 'cluster' && <Fragment>{renderCluster(u)}</Fragment>}
            </div>
          ))}
          <div style={{ height: padBottom }} aria-hidden="true" />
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
        <Composer
          conversationId={conv.id}
          replyTo={replyTo ? (items.find((m) => m.id === replyTo.id) ?? replyTo) : null}
          onCancelReply={() => setReplyTo(null)}
          onSent={() => {
            setReplyTo(null)
            stickRef.current = true
            setNewCount(0)
            if (hasNewer) {
              bottomOnNextRef.current = true
              actions.jumpToLatest(conv.id).catch(() => { bottomOnNextRef.current = false })
            }
          }}
        />
      )}
      {!readOnly && <RepliesSheetHost conv={conv} me={me} />}
    </section>
  )
}
