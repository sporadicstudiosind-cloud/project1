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
}

export interface Me extends PublicUser {
  createdAt: number
}

export interface Member extends PublicUser {
  role: MemberRole
  lastReadMessageId: number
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
