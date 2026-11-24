export type UserStatus = 'online' | 'away' | 'dnd' | 'invisible'
export type MemberRole = 'owner' | 'admin' | 'member'
export type ConversationType = 'dm' | 'group'

export interface PublicUser {
  id: number
  username: string
  displayName: string
  bio: string
  avatarColor: string
  avatarUrl: string | null
  status: UserStatus
  lastSeen: number | null
  online: boolean
  /** Global account role (not the per-conversation role; see Member). */
  role: UserRole
}

export interface Me extends PublicUser {
  createdAt: number
  readReceipts: boolean
  suspendedUntil: number | null
  strikes: number
}

export interface Member extends Omit<PublicUser, 'role'> {
  /** Role inside this conversation. */
  role: MemberRole
  /** Global account role. */
  userRole?: UserRole
  /** 0 when the member has read receipts off (server hides it). */
  lastReadMessageId: number
  lastDeliveredMessageId: number
}

export interface Attachment {
  url: string
  name: string
  type: string
}

export interface Reaction {
  emoji: string
  count: number
  userIds: number[]
}

export interface ReplyRef {
  id: number
  body: string
  author: { id: number; displayName: string }
}

export interface Message {
  id: number
  conversationId: number
  userId: number
  author: PublicUser
  body: string
  replyTo: ReplyRef | null
  attachment: Attachment | null
  createdAt: number
  editedAt: number | null
  deleted: boolean
  reactions: Reaction[]
  kind?: 'user' | 'system'
  moderation?: MessageModeration | null
}

export interface Conversation {
  id: number
  type: ConversationType
  name: string | null
  topic: string
  createdBy: number
  createdAt: number
  updatedAt: number
  members: Member[]
  lastMessage: Message | null
  unreadCount: number
  muted: boolean
  myRole: MemberRole
}

export type Dialog =
  | { kind: 'newDm' }
  | { kind: 'newGroup' }
  | { kind: 'settings' }
  | { kind: 'search' }
  | { kind: 'group'; conversationId: number }
  | { kind: 'admin' }

// ---- admin & moderation ----
export type UserRole = 'user' | 'admin'
export type Severity = 'none' | 'low' | 'medium' | 'high'
export type FlagSource = 'ai' | 'report' | 'admin'
export type FlagStatus = 'open' | 'upheld' | 'dismissed'
export type ModerationStatus = 'pending' | 'clean' | 'flagged' | 'error' | 'skipped'

export interface MessageModeration {
  status: ModerationStatus | null
  hidden: boolean
  flagId?: number | null
}

export interface Flag {
  id: number
  messageId: number
  conversationId: number
  user: PublicUser
  reporter: PublicUser | null
  body: string
  categories: string[]
  severity: Severity
  reason: string
  source: FlagSource
  model: string | null
  status: FlagStatus
  reviewedBy: number | null
  reviewedAt: number | null
  createdAt: number
  messageHidden: boolean
}

export interface AdminUser extends PublicUser {
  createdAt: number
  bannedAt: number | null
  banReason: string | null
  suspendedUntil: number | null
  strikes: number
  messageCount: number
}

export interface AdminUserConversation {
  id: number
  type: ConversationType
  name: string | null
  memberCount: number
}

export interface AdminStats {
  users: number
  bannedUsers: number
  suspendedUsers: number
  conversations: number
  messages: number
  messagesToday: number
  openFlags: number
  flagsToday: number
  onlineUsers: number
}

export interface AdminConversation {
  id: number
  type: ConversationType
  name: string | null
  memberCount: number
  messageCount: number
  lastMessageAt: number | null
  members: { id: number; username: string; displayName: string }[]
}

export interface AuditEntry {
  id: number
  admin: { id: number; displayName: string } | null
  action: string
  targetType: string | null
  targetId: number | null
  details: Record<string, unknown> | null
  createdAt: number
}

export type ModerationProvider = 'workers_ai' | 'openrouter' | 'gemini' // workers_ai only on the Cloudflare backend

export interface AdminSettings {
  moderation_enabled: boolean
  moderation_model: string
  moderation_mode: 'async' | 'block'
  hide_flagged: boolean
  strike_threshold: number
  suspension_hours: number
  ban_threshold: number
  announcement: string
  registration_open: boolean
  // Zero-cost providers (OpenRouter free models and Google AI Studio free tier).
  moderation_provider: ModerationProvider
  moderation_fallback: boolean
  openrouter_key_set: boolean // read-only
  openrouter_key_hint: string // read-only, masked
  gemini_key_set: boolean // read-only
  gemini_key_hint: string // read-only, masked
  gemini_model: string
  openrouter_daily_limit: number
  gemini_daily_limit: number
  openrouter_zero_retention: boolean
  moderation_batch_size: number
  moderation_batch_wait_seconds: number
  // Cloudflare Workers backend only (absent on the Node server):
  workers_ai_available?: boolean // read-only: the Worker has an AI binding
  workers_ai_model?: string
  workers_ai_daily_limit?: number
}

export interface TestResult {
  ok: boolean
  provider?: ModerationProvider | null
  model?: string | null
  error?: string
  latencyMs: number
}

export interface ProviderStatus {
  label: string
  configured: boolean
  model: string
  usedToday: number
  /** 0 = no local limit (the provider's own 429s decide). */
  dailyLimit: number
  available: boolean
  unavailableReason: string | null
  /** Epoch ms when the provider comes back, or null if unknown / no cutoff. */
  availableAt: number | null
}

export interface AiModerationStatus {
  primary: ModerationProvider
  fallback: boolean
  active: boolean
  /** Messages waiting to be scanned. */
  pending: number
  batchSize: number
  providers: Partial<Record<ModerationProvider, ProviderStatus>>
}

// ---- features ----
// Declaration merging keeps these additions out of the interface bodies other workers edit.
export interface PollOption {
  id: number
  text: string
  votes: number
  /** Omitted by the server for anonymous polls. */
  voterIds?: number[]
  mine: boolean
}

export interface Poll {
  question: string
  multiple: boolean
  anonymous: boolean
  closed: boolean
  totalVoters: number
  options: PollOption[]
}

export interface PinInfo {
  at: number
  by: number
}

export interface Message {
  /** User ids @mentioned in the body (server-resolved). */
  mentions: number[]
  poll: Poll | null
  pinned: PinInfo | null
  forwarded: boolean
}

export interface Conversation {
  pinned: boolean
  archived: boolean
  /** Up to 3 pinned messages, oldest pin first. */
  pinnedMessages: Message[]
}
