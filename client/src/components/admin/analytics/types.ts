// Response shapes of GET /api/admin/analytics/* (owner only). Identical on the Node server and the Worker.
export interface DayCount { date: string; count: number }
export interface Heatmap { timezone: 'UTC'; days: number; cells: number[][] }
export type FlagSeverity = 'low' | 'medium' | 'high'
export interface AFlag {
  id: number
  messageId: number | null
  at: number
  conversation: { id: number; name: string; type: 'dm' | 'group' | null } | null
  author: { id: number; username: string | null; displayName: string | null } | null
  categories: string[]
  severity: FlagSeverity
  status: 'open' | 'upheld' | 'dismissed'
  source: 'ai' | 'report' | 'admin'
  excerpt: string
}
export interface ConvRef { id: number; type: 'dm' | 'group'; name: string; isSuggestionBox: boolean; isGeneral?: boolean; count: number }
export interface PersonRef { id: number; username: string; displayName: string; count: number }

export interface UserAnalytics {
  user: {
    id: number; username: string; displayName: string; createdAt: number; lastSeen: number | null; role: 'owner' | 'admin' | 'mod' | 'trial' | 'user'
    strikes: number; status: 'active' | 'suspended' | 'banned'; bannedAt: number | null; banReason: string | null; suspendedUntil: number | null
  }
  messages: { total: number; last7: number; last30: number; firstAt: number | null; lastAt: number | null; deleted: number; edits: number; commands: number; avgLength: number }
  media: { photos: number; gifs: number; voice: number }
  reactions: { given: number; received: number }
  social: { people: number; dms: number; groups: number; groupsStarted: number }
  mentions: { sent: number; received: number }
  replies: { sent: number; received: number }
  moderation: { flags: number; open: number; upheld: number }
  reports: { filed: number; against: number }
  blocks: { given: number; received: number }
  devices: { pushSubscriptions: number; scheduledPending: number }
  badges: string[]
  daily30: DayCount[]
  heatmap: Heatmap
  topConversations: ConvRef[]
  topPeople: PersonRef[]
  flags: AFlag[]
  history: { id: number; at: number; action: string; by: { id: number; name: string | null } | null; reason: string | null; detail: string | null }[]
}

export interface Overview {
  days: number
  since: number
  totals: {
    users: number; bannedUsers: number; newUsers: number; activeToday: number; active7: number; active30: number
    messages: number; messagesPeriod: number; groups: number; dms: number; files: number; storedBytes: number | null; voiceNotes: number; blocklist: number
  }
  signupsPerDay: DayCount[]
  messagesPerDay: DayCount[]
  flagsPerDay: DayCount[]
  auditPerDay: DayCount[]
  hourly: number[]
  topUsers: (PersonRef & { flags: number })[]
  topConversations: (ConvRef & { flags: number })[]
  moderation: {
    total: number; open: number; upheld: number; dismissed: number; openAllTime: number
    bySource: { ai: number; report: number; admin: number }
    bySeverity: { low: number; medium: number; high: number }
    byCategory: { category: string; count: number }[]
  }
  aiUsage: { provider: string; label: string; usedToday: number; dailyLimit: number; configured: boolean }[]
}

export type ConvSort = 'active' | 'recent' | 'members' | 'flags' | 'created'
export interface ConvListItem {
  id: number; type: 'dm' | 'group'; name: string; isSuggestionBox: boolean; isGeneral?: boolean; members: number; messages: number
  lastActivity: number | null; flags: number; openFlags: number; createdAt: number
}
export interface ConvList { days: number; sort: ConvSort; page: number; pageSize: number; total: number; conversations: ConvListItem[] }

export interface ConvDetail {
  conversation: {
    id: number; type: 'dm' | 'group'; name: string; isSuggestionBox: boolean; isGeneral?: boolean; createdAt: number; createdBy: { id: number; name: string | null } | null
    theme: string | null; themeByStaff: boolean; slowModeSeconds: number; memberCount: number
  }
  counts: { messages: number; last30: number; firstAt: number | null; lastAt: number | null; deleted: number; pinned: number; reactions: number }
  media: { photos: number; gifs: number; voice: number; otherFiles: number }
  members: { id: number; username: string; displayName: string; role: 'owner' | 'admin' | 'member'; joinedAt: number; banned: boolean; messages: number; lastMessageAt: number | null; flags: number }[]
  topPosters: PersonRef[]
  daily30: DayCount[]
  heatmap: Heatmap
  moderation: { flags: number; open: number }
  flags: AFlag[]
}

export const analyticsApi = {
  overview: (days: number) => `/admin/analytics/overview?days=${days}`,
  conversations: (sort: ConvSort, days: number, q: string, page: number) =>
    `/admin/analytics/conversations?sort=${sort}&days=${days}&page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
  conversation: (id: number) => `/admin/analytics/conversations/${id}`,
  user: (id: number) => `/admin/analytics/users/${id}`,
}
