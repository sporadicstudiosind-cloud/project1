import type { Conversation, Member, Me, Message, PublicUser, UserStatus } from './types'

export const TYPING_TTL_MS = 4000

export interface MessageBucket {
  items: Message[]
  hasMore: boolean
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
  | { type: 'memberRead'; conversationId: number; userId: number; messageId: number }
  | { type: 'memberDelivered'; conversationId: number; userId: number; messageId: number }
  | { type: 'typing'; conversationId: number; userId: number; displayName: string; isTyping: boolean; at: number }
  | { type: 'expireTyping'; now: number }
  | PresenceAction
  | { type: 'userUpdated'; user: PublicUser }
  | { type: 'mention'; conversationId: number }
  | { type: 'blockedIds'; ids: number[] }

function omitKey<T>(record: Record<number, T>, key: number): Record<number, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

function mergeMessages(a: Message[], b: Message[]): Message[] {
  const byId = new Map<number, Message>()
  for (const m of a) byId.set(m.id, m)
  for (const m of b) byId.set(m.id, m)
  return [...byId.values()].sort((x, y) => x.id - y.id)
}

function setConversation(state: State, conv: Conversation): State {
  return { ...state, conversations: { ...state.conversations, [conv.id]: conv } }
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

export function reducer(state: State, action: Action): State {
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
      return setConversation(state, action.conversation)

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
      return {
        ...state,
        messages: { ...state.messages, [action.conversationId]: { items, hasMore } },
      }
    }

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
      const c = state.conversations[cid]
      if (c) {
        const mine = m.userId === action.myId
        next = setConversation(next, {
          ...c,
          lastMessage: m,
          updatedAt: Math.max(c.updatedAt, m.createdAt),
          unreadCount: action.countUnread && !mine ? c.unreadCount + 1 : c.unreadCount,
        })
      }
      const bucket = state.messages[cid]
      if (bucket) {
        next = {
          ...next,
          messages: { ...next.messages, [cid]: { ...bucket, items: mergeMessages(bucket.items, [m]) } },
        }
      }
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
      const c = next.conversations[cid]
      if (c && c.lastMessage?.id === m.id) next = setConversation(next, { ...c, lastMessage: m })
      return next
    }

    case 'memberDelivered': {
      const c = state.conversations[action.conversationId]
      if (!c) return state
      const next = updateMembers(c, (mm) =>
        mm.id === action.userId && mm.lastDeliveredMessageId < action.messageId
          ? { ...mm, lastDeliveredMessageId: action.messageId }
          : mm,
      )
      return next === c ? state : setConversation(state, next)
    }

    case 'memberRead': {
      const c = state.conversations[action.conversationId]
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
      const me = state.me && state.me.id === user.id ? { ...state.me, ...user } : state.me
      return { ...state, me, conversations, messages }
    }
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
