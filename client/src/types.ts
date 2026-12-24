export type UserStatus = 'online' | 'away' | 'dnd' | 'invisible'
export type MemberRole = 'owner' | 'admin' | 'member'
export type ConversationType = 'dm' | 'group'

export interface PublicUser {
  /** Avatar effect around the picture (1.5+). */
  pfpEffect?: string | null
  /** Shop title, bubble colour (#rrggbb) and send animation. */
  title?: string | null
  bubbleColor?: string | null
  sendFx?: string | null
  /** Wealth tag: level is the number of zeros (2 = 100 credits, 9 = a billion). */
  wealth?: { name: string; level: number } | null
  id: number
  /** Owner-set verified tick (cleared when the name changes). */
  verified?: boolean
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
  /** Public profile: listed in Discover and people search (default true). */
  discoverable?: boolean
  /** Chosen palette id; null = follow the site default (Auto). */
  theme?: string | null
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
  /** Per-conversation nickname set by any member; null when unset. */
  nickname?: string | null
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
  deleted?: boolean
  hasAttachment?: boolean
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
  command?: 'roll' | 'flip' | '8ball' | 'shrug' | null // ---- chatfx ----
  moderation?: MessageModeration | null
}

export interface Conversation {
  id: number
  type: ConversationType
  name: string | null
  /** Group photo (an /uploads/ URL); null = initials. */
  avatarUrl?: string | null
  topic: string
  createdBy: number
  createdAt: number
  updatedAt: number
  members: Member[]
  lastMessage: Message | null
  unreadCount: number
  muted: boolean
  /** The owner locked it: everyone reads and reacts, only the owner and admins write. */
  readOnly?: boolean
  myRole: MemberRole
  /** The global "Suggestion box" everyone is in (no member list, cannot be left). */
  isGlobal?: boolean
  /** Which site channel: 'suggestions' (the Suggestion box), 'general' (#general; can be hidden per user), or the private
   *  staff ones, 'court' (owner + admins) and 'mods' (owner, admins, mods). */
  globalKind?: 'suggestions' | 'general' | 'court' | 'mods' | null
  /** Per-chat palette id; null/absent = each member's own theme. */
  theme?: string | null
}

export type Dialog =
  | { kind: 'newDm' }
  | { kind: 'newGroup' }
  | { kind: 'settings' }
  | { kind: 'search' }
  | { kind: 'group'; conversationId: number }
  | { kind: 'admin'; /** Opens the Users section with this person's drawer. */ userId?: number; /** 1.5: open on this admin section. */ tab?: string }
  | { kind: 'discover' }
  | { kind: 'invite' } // 1.5: invite friends, credits, avatar effects
  | { kind: 'saved' }
  | { kind: 'announcements' } // ---- announcements ----

// ---- admin & moderation ----
// ---- v4:CLIENT-ADMIN ----
export type UserRole = 'owner' | 'admin' | 'mod' | 'trial' | 'user'
// ---- end v4:CLIENT-ADMIN ----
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
  /** Locked theme ids staff unlocked for this user. */
  grantedThemes?: string[]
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
  // ---- v3:ADMIN-UX2 ----
  /** Resolved target (server): label is the username / conversation name, null when unknown. */
  target?: AuditTarget | null
  // ---- end v3:ADMIN-UX2 ----
}

export type ModerationProvider = 'workers_ai' | 'openrouter' | 'gemini' | 'groq' | 'cerebras' | 'mistral' | 'github' | 'custom' // workers_ai only on the Cloudflare backend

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
  groq_key_set: boolean // read-only
  groq_key_hint: string // read-only, masked
  groq_model: string
  groq_daily_limit: number
  cerebras_key_set: boolean // read-only
  cerebras_key_hint: string // read-only, masked
  cerebras_model: string
  cerebras_daily_limit: number
  mistral_key_set: boolean // read-only
  mistral_key_hint: string // read-only, masked
  mistral_model: string
  mistral_daily_limit: number
  // Cloudflare backend only (absent on the Node server):
  github_key_set?: boolean
  github_key_hint?: string
  github_model?: string
  github_daily_limit?: number
  custom_key_set?: boolean
  custom_key_hint?: string
  custom_model?: string
  custom_base_url?: string
  custom_daily_limit?: number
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
  /** Errors in a row from the provider's own side (0 = none). */
  failing?: number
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

// ---- v3:MSG ----
export interface Message {
  /** Viewer-specific: whether the viewer starred this message. */
  starred?: boolean
  /** Viewer-specific: whether the viewer saved (bookmarked) this message. Private to the viewer. */
  bookmarked?: boolean
  /** Number of messages whose reply_to_id is this message. */
  replyCount?: number
  /** Send effect picked for just this message. */
  fx?: string | null
  /** Client-generated id echoed back for the sender's optimistic reconciliation. */
  clientId?: string | null
  /** Optimistic send in flight (client only). Same type as the COMPOSER declaration, so both merge. */
  pending?: boolean
  /** Optimistic send failed (client only). */
  failed?: boolean
}
// ---- end v3:MSG ----

export interface Conversation {
  pinned: boolean
  archived: boolean
  /** My sidebar category for this chat (private to me); null = none. */
  folderId?: number | null
  /** Up to 3 pinned messages, oldest pin first. */
  pinnedMessages: Message[]
}

// ---- v3:ADMIN-UX2 ----
export interface AuditTarget {
  type: string
  id: number | null
  label: string | null
}

export interface AdminNote {
  id: number
  userId: number
  admin: { id: number; displayName: string } | null
  kind: 'note' | 'warning'
  body: string
  createdAt: number
}

export type BulkUserAction = 'ban' | 'unban' | 'suspend' | 'unsuspend' | 'logout'
// ---- end v3:ADMIN-UX2 ----

// ---- v3:PANELS ----
export type MediaKind = 'images' | 'files' | 'links'

/** One row of GET /conversations/:id/media. `url` is set for kind 'links'. */
export interface MediaItem {
  messageId: number
  attachment: Attachment | null
  url?: string
  createdAt: number
  author: PublicUser
}

/** GET /users/:id: the public user plus bio and join date. */
export interface UserProfile extends PublicUser {
  createdAt: number
}

export interface MutualConversation {
  id: number
  type: ConversationType
  name: string | null
}

export interface UserProfileResponse {
  user: UserProfile
  mutualConversations: MutualConversation[]
  badges?: string[]
}
// ---- end v3:PANELS ----

// ---- v3:SIDEBAR ----
export type NotifyLevel = 'all' | 'mentions' | 'none'

export interface CustomStatus {
  text: string
  emoji: string
  /** Epoch ms, or null for "until I clear it". Expired statuses are already null from the server. */
  expiresAt: number | null
}

export interface PublicUser {
  customStatus?: CustomStatus | null
}

export interface Conversation {
  /** Per-viewer notification level; `muted` stays equal to `notify === 'none'`. Absent = 'all'. */
  notify?: NotifyLevel
  slowModeSeconds?: number
}
// ---- end v3:SIDEBAR ----

// ---- v3:COMPOSER ----
export interface Message {
  /** Client-only optimistic state. Pending messages have negative ids until the server confirms them. */
  pending?: boolean
  failed?: boolean
  error?: string | null
}
// ---- end v3:COMPOSER ----

// ---- v4:CLIENT-ADMIN ----
export interface Me {
  /** Effective permission keys for this account (the owner holds every key). Absent on servers before v4. */
  permissions?: string[]
  /** The base role's permissions alone (no custom roles). Some powers need them from the role, e.g. deleting files. */
  basePermissions?: string[]
  /** The owner paused this account's staff powers. */
  powersFrozen?: boolean
  /** Powers lent by the owner, until a time (epoch ms). */
  loans?: { perm: string; until: number }[]
}
// ---- end v4:CLIENT-ADMIN ----

// ---- prefs ----
export interface AccountPrefs {
  mode?: 'system' | 'light' | 'dark'
  chatBg?: 'none' | 'dots' | 'grid' | 'waves' | 'confetti' | 'glow' | 'stripes'
  density?: 'comfortable' | 'compact'
  fontSize?: 'S' | 'M' | 'L' | 'XL'
  /** My own accent colour (#rrggbb) over any theme; null = the theme's. */
  accent?: string | null
  bubble?: 'round' | 'soft' | 'square'
  font?: 'default' | 'round' | 'serif' | 'mono'
  /** null = follow the operating system. */
  reduceMotion?: boolean | null
  /** 1.5 graphics level and ULTRA effect. */
  motion?: 'lite' | 'full' | 'max'
  ultra?: 'off' | 'liquid' | 'aurora' | 'particles' | 'parallax'
  /** 1.5 Home quick buttons (widget ids, in order). */
  homeWidgets?: string[]
  /** Home blocks in order: 'recent', 'photos:h' (half width), '-shop' (hidden). */
  homeBlocks?: string[]
}

export interface PublicUser {
  /** Profile banner color (#rrggbb), or null for none. */
  bannerColor?: string | null
}

export interface Me {
  prefs?: AccountPrefs
}
// ---- end prefs ----

// ---- custom roles ----
/** A custom role as shown next to a name: symbol badge, with the name as its label. */
export interface CustomRoleBadge {
  id: number
  name: string
  symbol: string
  /** #rrggbb */
  color: string
}

export interface PublicUser {
  /** Custom roles held, highest position first. Absent on servers without custom roles. */
  customRoles?: CustomRoleBadge[]
  /** Name colour from the highest role with the custom_name_color perk; null = default colour. */
  nameColor?: string | null
}

export type CustomRoleStatKey = 'member_since' | 'messages_sent' | 'reactions_received' | 'themes_unlocked' | 'days_active'

export interface UserProfileResponse {
  /** Public stats the user's custom roles turn on (only the enabled ones). */
  customRoleStats?: { key: CustomRoleStatKey; value: number }[]
}

export interface Me {
  /** Per-account caps (custom-role perks can raise them). Absent on older servers. */
  limits?: { messageMax: number; uploadMax: number }
}
// ---- end custom roles ----

// ---- profile staff actions ----
/** Actions a profile card's Staff section can offer (GET /api/users/:id/staff-actions). */
export type StaffAction = 'suspend' | 'ban' | 'logout' | 'reset_password' | 'edit' | 'change_role' | 'custom_roles' | 'restore_general' | 'lock_name'
export interface StaffActionsResponse {
  actions: StaffAction[]
  /**
   * Whether the viewer may see this person's staff data at all (mods and custom-role holders: plain users only;
   * admins: mods and users; the owner: everyone). false hides the card's Staff section. Absent on older servers.
   */
  visible?: boolean
  /** Roles the viewer may give (only with change_role). */
  assignableRoles?: UserRole[]
  /** safety_require_reason: ban and suspend need a reason of at least 3 characters. */
  requireReason?: boolean
  /** Moderation state of the person (only when visible). */
  target?: { id: number; role: UserRole; bannedAt: number | null; suspendedUntil: number | null; nameLocked?: boolean }
}

// ---- algo ---- Suggestion box votes (present on a message once it has any votes).
export interface SuggestionVotes {
  up: number
  down: number
  /** The viewer's own vote: 1, -1 or 0. */
  mine: number
  /** Client overlay only: whether `mine` is known from this viewer's own vote response. */
  mineKnown?: boolean
}
export interface Message {
  votes?: SuggestionVotes
}

// ---- name holds ----
export interface PublicUser {
  /** True when this account is name-held: shown as "Hidden user" with no handle (see NameHeldScreen). */
  nameHidden?: boolean
}
export interface Me {
  /** Hidden from everyone because the name broke the rules; only renaming is allowed until it passes. */
  nameHeld?: boolean
  /** Staff locked the display name and @handle: the user cannot change them. */
  nameLocked?: boolean
}
export interface AdminUser {
  nameHeldAt?: number | null
  nameHeldReason?: string | null
  nameLocked?: boolean
}
// ---- end name holds ----

/** One row of the Saved list (GET /api/bookmarks): a message the viewer bookmarked, and when. */
export interface Bookmark {
  savedAt: number
  message: Message
}
