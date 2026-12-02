import type { Conversation, Member, Me, Message, PublicUser, UserStatus } from './types'

export const TYPING_TTL_MS = 4000

export interface MessageBucket {
  items: Message[]
  hasMore: boolean
  // ---- v3:SCROLL ----
  /** True when the window is not contiguous with the newest messages (opened at a jump target). */
  hasNewer?: boolean
  // ---- end v3:SCROLL ----
}

export interface TypingEntry {
  displayName: string
  at: number
}

export interface State {
  status: 'loading' | 'anon' | 'authed'
  me: Me | null
  /** Whether the browser window currently has focus. */
  focused: boolean
  activeId: number | null
  conversations: Record<number, Conversation>
  /** Loaded messages per conversation, ascending by id. Absent = not loaded yet. */
  messages: Record<number, MessageBucket>
  typing: Record<number, Record<number, TypingEntry>>
  /** Conversations holding an unread @mention of me; cleared when opened. */
  mentioned: Record<number, true>
  /** Users I have blocked (from GET /api/blocks at startup). */
  blockedIds: number[]
  // ---- v3:SCROLL ----
  /**
   * The viewer's read position captured when a conversation was opened (before it was marked read).
   * messageId 0 = unknown. count = the unread count at that moment. Drives the "New messages" divider.
   */
  unreadAnchor: Record<number, { messageId: number; count: number }>
  /** Pending request to show a message in the open conversation. `seq` changes on every request. */
  jump: { conversationId: number; messageId: number; seq: number } | null
  // ---- end v3:SCROLL ----
  /**
   * ---- spectate ---- A conversation staff watch live, read-only (spectate.ts). Kept apart from `conversations` so it
   * never shows in the sidebar; its messages live in `messages` like any other while it is open.
   */
  spectate: { conversation: Conversation; reason?: string } | null
}

export const initialState: State = {
  status: 'loading',
  me: null,
  focused: true,
  activeId: null,
  conversations: {},
  messages: {},
  typing: {},
  mentioned: {},
  blockedIds: [],
  // ---- v3:SCROLL ----
  unreadAnchor: {},
  jump: null,
  // ---- end v3:SCROLL ----
  spectate: null,
}

type PresenceAction = {
  type: 'presence'
  userId: number
  online?: boolean
  status?: UserStatus
  lastSeen?: number | null
}

export type Action =
  | { type: 'me'; me: Me | null }
  | { type: 'focus'; focused: boolean }
  | { type: 'conversations'; list: Conversation[] }
  | { type: 'upsertConversation'; conversation: Conversation }
  | { type: 'removeConversation'; id: number }
  | { type: 'setActive'; id: number | null }
  | { type: 'messagesLoaded'; conversationId: number; messages: Message[]; hasMore: boolean; prepend: boolean }
  | { type: 'messageArrived'; message: Message; myId: number; countUnread: boolean }
  | { type: 'messageUpdated'; message: Message }
  | { type: 'messageRemoved'; conversationId: number; messageId: number }
  | { type: 'memberRead'; conversationId: number; userId: number; messageId: number }
  | { type: 'memberDelivered'; conversationId: number; userId: number; messageId: number }
  | { type: 'typing'; conversationId: number; userId: number; displayName: string; isTyping: boolean; at: number }
  | { type: 'expireTyping'; now: number }
  | PresenceAction
  | { type: 'userUpdated'; user: PublicUser }
  | { type: 'mention'; conversationId: number }
  | { type: 'blockedIds'; ids: number[] }
  // ---- v3:SCROLL ----
  | { type: 'unreadAnchor'; conversationId: number; messageId: number; count: number }
  /** Replaces the loaded window (jump target window, or the newest page). hasNewer=false = contiguous to the newest. */
  | { type: 'messagesWindow'; conversationId: number; messages: Message[]; hasMore: boolean; hasNewer: boolean }
  /** Appends a newer page to a non-contiguous window. */
  | { type: 'messagesNewer'; conversationId: number; messages: Message[]; hasNewer: boolean }
  | { type: 'jumpRequest'; conversationId: number; messageId: number; seq: number }
  /** The chat has scrolled to the request with this seq; clears it so a remount does not repeat the jump. */
  | { type: 'jumpDone'; seq: number }
  // ---- end v3:SCROLL ----
  // ---- v3:COMPOSER ----
  /** Adds an optimistic (pending) message to the open bucket. */
  | { type: 'pendingAdd'; message: Message }
  /** Removes the optimistic message with this clientId (after success, a policy rejection or a discard). */
  | { type: 'pendingRemove'; conversationId: number; clientId: string }
  | { type: 'pendingPatch'; conversationId: number; clientId: string; patch: Partial<Message> }
  // ---- end v3:COMPOSER ----
  // ---- spectate ----
  | { type: 'spectateStart'; conversation: Conversation; reason?: string }
  /** Ends spectating (when `id` is given, only if that conversation is the one watched) and drops its messages. */
  | { type: 'spectateEnd'; id?: number }

function omitKey<T>(record: Record<number, T>, key: number): Record<number, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

function mergeMessages(a: Message[], b: Message[]): Message[] {
  const byId = new Map<number, Message>()
  for (const m of a) byId.set(m.id, m)
  for (const m of b) byId.set(m.id, m)
  // ---- v3:COMPOSER ----
  // Optimistic (pending) messages have negative ids and always sort after confirmed ones, in send order.
  const key = (m: Message) => (m.id < 0 ? Number.MAX_SAFE_INTEGER : m.id)
  return [...byId.values()].sort((x, y) => key(x) - key(y))
  // ---- end v3:COMPOSER ----
}

function setConversation(state: State, conv: Conversation): State {
  // ---- spectate ---- the watched conversation is updated in place, never added to the list
  if (state.spectate?.conversation.id === conv.id && !state.conversations[conv.id]) {
    return { ...state, spectate: { ...state.spectate, conversation: conv } }
  }
  return { ...state, conversations: { ...state.conversations, [conv.id]: conv } }
}

/** A listed conversation, or the one being spectated. */
function convOf(state: State, id: number): Conversation | undefined {
  return state.conversations[id] ?? (state.spectate?.conversation.id === id ? state.spectate.conversation : undefined)
}

/** Clears spectating and drops the watched conversation's messages (unless it is also a listed conversation). */
function endSpectate(state: State): State {
  if (!state.spectate) return state
  const id = state.spectate.conversation.id
  const listed = !!state.conversations[id]
  return {
    ...state,
    spectate: null,
    messages: listed ? state.messages : omitKey(state.messages, id),
    typing: listed ? state.typing : omitKey(state.typing, id),
  }
}

function updateMembers(conv: Conversation, fn: (m: Member) => Member): Conversation {
  let changed = false
  const members = conv.members.map((m) => {
    const next = fn(m)
    if (next !== m) changed = true
    return next
  })
  return changed ? { ...conv, members } : conv
}

function applyPresence<T extends Omit<PublicUser, 'role'>>(u: T, p: PresenceAction): T {
  if (u.id !== p.userId) return u
  return {
    ...u,
    online: p.online ?? u.online,
    status: p.status ?? u.status,
    lastSeen: p.lastSeen !== undefined ? p.lastSeen : u.lastSeen,
  }
}

// ---- v3:COMPOSER ----
/** Optimistic-send helpers. Pending messages carry a negative id and the clientId they were sent with. */
function withItems(state: State, conversationId: number, fn: (items: Message[]) => Message[]): State {
  const bucket = state.messages[conversationId]
  if (!bucket) return state
  return { ...state, messages: { ...state.messages, [conversationId]: { ...bucket, items: fn(bucket.items) } } }
}

/** Whichever arrives first (socket message:new or the POST response), the server copy replaces the optimistic one. */
function dropPendingEcho(state: State, message: Message): State {
  if (!message.clientId) return state
  const isEcho = (x: Message) => x.id < 0 && x.clientId === message.clientId
  return withItems(state, message.conversationId, (items) => (items.some(isEcho) ? items.filter((x) => !isEcho(x)) : items))
}

function composerReducer(state: State, action: Action): State | null {
  switch (action.type) {
    case 'messageRemoved':
      return withItems(state, action.conversationId, (items) => items.filter((x) => x.id !== action.messageId))
    case 'pendingAdd':
      return withItems(state, action.message.conversationId, (items) => [...items, action.message])
    case 'pendingRemove':
      return withItems(state, action.conversationId, (items) =>
        items.filter((x) => !(x.id < 0 && x.clientId === action.clientId)),
      )
    case 'pendingPatch':
      return withItems(state, action.conversationId, (items) =>
        items.map((x) => (x.id < 0 && x.clientId === action.clientId ? { ...x, ...action.patch } : x)),
      )
    default:
      return null
  }
}
// ---- end v3:COMPOSER ----

export function reducer(state: State, action: Action): State {
  // ---- v3:COMPOSER ----
  if (action.type === 'messageArrived') state = dropPendingEcho(state, action.message)
  const composer = composerReducer(state, action)
  if (composer) return composer
  // ---- end v3:COMPOSER ----
  switch (action.type) {
    case 'me': {
      if (!action.me) return { ...initialState, status: 'anon' }
      return { ...state, me: action.me, status: 'authed' }
    }

    case 'focus':
      return state.focused === action.focused ? state : { ...state, focused: action.focused }

    case 'conversations': {
      const conversations: Record<number, Conversation> = {}
      for (const c of action.list) conversations[c.id] = c
      return { ...state, conversations }
    }

    case 'upsertConversation':
      // A real membership (e.g. added to the group) replaces spectating it.
      if (state.spectate?.conversation.id === action.conversation.id) {
        const ended = endSpectate(state)
        return { ...ended, conversations: { ...ended.conversations, [action.conversation.id]: action.conversation } }
      }
      return setConversation(state, action.conversation)

    // ---- spectate ----
    case 'spectateStart': {
      const base = state.spectate && state.spectate.conversation.id !== action.conversation.id ? endSpectate(state) : state
      return { ...base, activeId: null, spectate: { conversation: action.conversation, reason: action.reason } }
    }
    case 'spectateEnd':
      if (!state.spectate || (action.id !== undefined && state.spectate.conversation.id !== action.id)) return state
      return endSpectate(state)

    case 'removeConversation': {
      const conversations = { ...state.conversations }
      delete conversations[action.id]
      const messages = { ...state.messages }
      delete messages[action.id]
      const typing = { ...state.typing }
      delete typing[action.id]
      return {
        ...state,
        conversations,
        messages,
        typing,
        activeId: state.activeId === action.id ? null : state.activeId,
      }
    }

    case 'setActive': {
      // ---- spectate ---- opening a real chat ends spectating
      if (action.id !== null && state.spectate) state = endSpectate(state)
      // Opening a conversation also clears its @mention badge.
      const mentioned = action.id !== null && state.mentioned[action.id] ? omitKey(state.mentioned, action.id) : state.mentioned
      const base = mentioned === state.mentioned ? state : { ...state, mentioned }
      if (action.id === null) return base.activeId === null ? base : { ...base, activeId: null }
      const c = base.conversations[action.id]
      if (!c || c.unreadCount === 0) return { ...base, activeId: action.id }
      return { ...setConversation(base, { ...c, unreadCount: 0 }), activeId: action.id }
    }

    case 'mention': {
      if (state.mentioned[action.conversationId]) return state
      return { ...state, mentioned: { ...state.mentioned, [action.conversationId]: true } }
    }

    case 'blockedIds':
      return { ...state, blockedIds: action.ids }

    case 'messagesLoaded': {
      const existing = state.messages[action.conversationId]
      const items = mergeMessages(existing?.items ?? [], action.messages)
      const hasMore = action.prepend
        ? action.hasMore
        : existing && existing.items.length > 0
          ? existing.hasMore
          : action.hasMore
      // ---- v3:SCROLL ----
      const hasNewer = existing?.hasNewer ? { hasNewer: true } : {}
      return {
        ...state,
        messages: { ...state.messages, [action.conversationId]: { items, hasMore, ...hasNewer } },
      }
      // ---- end v3:SCROLL ----
    }

    // ---- v3:SCROLL ----
    case 'unreadAnchor':
      return {
        ...state,
        unreadAnchor: {
          ...state.unreadAnchor,
          [action.conversationId]: { messageId: action.messageId, count: action.count },
        },
      }

    case 'messagesWindow': {
      // Keep optimistic (pending) messages in the window: they are not on the server yet.
      const pending = (state.messages[action.conversationId]?.items ?? []).filter((m) => m.id < 0)
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.conversationId]: {
            items: mergeMessages(pending, action.messages),
            hasMore: action.hasMore,
            hasNewer: action.hasNewer,
          },
        },
      }
    }

    case 'messagesNewer': {
      const existing = state.messages[action.conversationId]
      if (!existing) return state
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.conversationId]: {
            ...existing,
            items: mergeMessages(existing.items, action.messages),
            hasNewer: action.hasNewer,
          },
        },
      }
    }

    case 'jumpRequest':
      return { ...state, jump: { conversationId: action.conversationId, messageId: action.messageId, seq: action.seq } }

    case 'jumpDone':
      return state.jump?.seq === action.seq ? { ...state, jump: null } : state
    // ---- end v3:SCROLL ----

    case 'messageArrived': {
      let m = action.message
      const cid = m.conversationId
      // The same message can arrive twice (socket message:new and the POST response), possibly after a newer
      // message:updated (e.g. hidden by moderation). Keep the existing state, but fill in a body the room
      // broadcast blanked (authors get their own text in the POST response).
      const existing = state.messages[cid]?.items.find((x) => x.id === m.id)
      if (existing) {
        m = !existing.body && m.body && !existing.deleted ? { ...existing, body: m.body, attachment: m.attachment } : existing
      }
      let next = state
      const c = convOf(state, cid)
      if (c) {
        const mine = m.userId === action.myId
        next = setConversation(next, {
          ...c,
          lastMessage: m,
          updatedAt: Math.max(c.updatedAt, m.createdAt),
          // Already loaded (a refetch or the POST response got there first): the server's unread count includes it.
          unreadCount: action.countUnread && !mine && !existing ? c.unreadCount + 1 : c.unreadCount,
        })
      }
      const bucket = state.messages[cid]
      // ---- v3:SCROLL ----
      // A non-contiguous window must not grow at the bottom: the message is picked up by the newer-page catch-up.
      if (bucket && !bucket.hasNewer) {
        next = {
          ...next,
          messages: { ...next.messages, [cid]: { ...bucket, items: mergeMessages(bucket.items, [m]) } },
        }
      }
      // ---- end v3:SCROLL ----
      const typingHere = state.typing[cid]
      if (typingHere && typingHere[m.userId]) {
        const copy = { ...typingHere }
        delete copy[m.userId]
        next = { ...next, typing: { ...next.typing, [cid]: copy } }
      }
      return next
    }

    case 'messageUpdated': {
      let m = action.message
      const cid = m.conversationId
      // Room broadcasts blank hidden messages; the author keeps their own text (shown with a "hidden" label).
      if (m.moderation?.hidden && !m.deleted && state.me && m.userId === state.me.id && !m.body) {
        const prev = state.messages[cid]?.items.find((x) => x.id === m.id)
        if (prev?.body || prev?.attachment) m = { ...m, body: prev.body, attachment: prev.attachment, poll: m.poll ?? prev.poll }
      }
      let next = state
      const bucket = state.messages[cid]
      if (bucket) {
        next = {
          ...next,
          messages: {
            ...next.messages,
            [cid]: { ...bucket, items: bucket.items.map((x) => (x.id === m.id ? (m as Message) : x)) },
          },
        }
      }
      const c = convOf(next, cid)
      if (c && c.lastMessage?.id === m.id) next = setConversation(next, { ...c, lastMessage: m })
      return next
    }

    case 'memberDelivered': {
      const c = convOf(state, action.conversationId)
      if (!c) return state
      const next = updateMembers(c, (mm) =>
        mm.id === action.userId && mm.lastDeliveredMessageId < action.messageId
          ? { ...mm, lastDeliveredMessageId: action.messageId }
          : mm,
      )
      return next === c ? state : setConversation(state, next)
    }

    case 'memberRead': {
      const c = convOf(state, action.conversationId)
      if (!c) return state
      const members = c.members.map((mm) =>
        mm.id === action.userId && mm.lastReadMessageId < action.messageId
          ? {
              ...mm,
              lastReadMessageId: action.messageId,
              // Reading implies delivery.
              lastDeliveredMessageId: Math.max(mm.lastDeliveredMessageId, action.messageId),
            }
          : mm,
      )
      const isMe = state.me?.id === action.userId
      const reachedLatest = (c.lastMessage?.id ?? 0) <= action.messageId
      const unreadCount = isMe && reachedLatest ? 0 : c.unreadCount
      return setConversation(state, { ...c, members, unreadCount })
    }

    case 'typing': {
      const next = { ...(state.typing[action.conversationId] ?? {}) }
      if (action.isTyping) next[action.userId] = { displayName: action.displayName, at: action.at }
      else delete next[action.userId]
      return { ...state, typing: { ...state.typing, [action.conversationId]: next } }
    }

    case 'expireTyping': {
      let changed = false
      const typing: State['typing'] = {}
      for (const [cid, users] of Object.entries(state.typing)) {
        const kept: Record<number, TypingEntry> = {}
        for (const [uid, entry] of Object.entries(users)) {
          if (action.now - entry.at < TYPING_TTL_MS) kept[Number(uid)] = entry
          else changed = true
        }
        if (Object.keys(kept).length > 0) typing[Number(cid)] = kept
        else if (Object.keys(users).length > 0) changed = true
      }
      return changed ? { ...state, typing } : state
    }

    case 'presence': {
      let changed = false
      const conversations: Record<number, Conversation> = {}
      for (const c of Object.values(state.conversations)) {
        const next = updateMembers(c, (m) => applyPresence(m, action))
        if (next !== c) changed = true
        conversations[c.id] = next
      }
      const me = state.me && state.me.id === action.userId ? applyPresence(state.me, action) : state.me
      if (!changed && me === state.me) return state
      return { ...state, me, conversations: changed ? conversations : state.conversations }
    }

    case 'userUpdated': {
      const user = action.user
      const conversations: Record<number, Conversation> = {}
      for (const c of Object.values(state.conversations)) {
        conversations[c.id] = updateMembers(c, (m) =>
          m.id === user.id ? { ...m, ...user, role: m.role, lastReadMessageId: m.lastReadMessageId } : m,
        )
      }
      const messages: Record<number, MessageBucket> = {}
      for (const [cid, bucket] of Object.entries(state.messages)) {
        messages[Number(cid)] = {
          ...bucket,
          items: bucket.items.map((x) =>
            x.author.id === user.id ? { ...x, author: { ...x.author, ...user } } : x,
          ),
        }
      }
      // A name-held account still sees its own real name (the masked "Hidden user" payload is for everyone else).
      const me = state.me && state.me.id === user.id && !user.nameHidden ? { ...state.me, ...user } : state.me
      return { ...state, me, conversations, messages }
    }
    default:
      return state // actions handled by v3 sub-reducers or unknown: no change
  }
}

export function createStore() {
  let state: State = initialState
  const listeners = new Set<() => void>()
  return {
    getState: (): State => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispatch(action: Action): void {
      const next = reducer(state, action)
      if (next === state) return
      state = next
      listeners.forEach((l) => l())
    },
  }
}

/** The single app store. Synchronous reads let async actions see fresh state. */
export const store = createStore()
