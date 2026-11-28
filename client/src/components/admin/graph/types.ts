import { req } from '../../../api'
import type { UserRole } from '../../../types'

// GET /api/admin/graph (view_user_graph). Counts, ids and timestamps only; never message text.

export type EdgeType = 'group' | 'dm' | 'reply' | 'mention' | 'reaction'
export type GraphWindow = '7d' | '30d' | '90d' | 'all'

export interface GraphNode {
  id: number
  username: string
  displayName: string
  avatarUrl: string | null
  avatarColor: string | null
  role: UserRole
  customRoles: { id: number; name: string; symbol: string; color: string | null }[]
  banned: boolean
  suspended: boolean
  /** Messages sent in the window. */
  messages: number
  /** 7 (Sunday..Saturday) x 24 (UTC hour) message counts in the window; null when there are none. */
  heatmap: number[][] | null
}

export interface GraphEdge {
  type: EdgeType
  source: number
  target: number
  weight: number
  /** reply, mention and reaction: source acted on target. group and dm: source < target. */
  directed: boolean
  /** group: when the pair first shared a group. */
  since?: number | null
  /** dm: messages exchanged in the window. */
  messages?: number
}

export interface GraphData {
  window: GraphWindow
  since: number | null
  generatedAt: number
  timezone: 'UTC'
  types: EdgeType[]
  nodes: GraphNode[]
  edges: GraphEdge[]
  truncated: { total: number; kept: number; reason: string } | null
  cached: boolean
  cacheSeconds: number
  refreshSeconds: number
}

export interface GraphFilters {
  types: EdgeType[]
  minWeight: number
  focus: number | null
}

export function fetchGraph(win: GraphWindow, refresh: boolean, f: GraphFilters): Promise<GraphData> {
  const q = new URLSearchParams({ window: win, types: f.types.join(','), minWeight: String(f.minWeight) })
  if (refresh) q.set('refresh', '1')
  if (f.focus != null) q.set('focus', String(f.focus))
  return req<GraphData>('GET', `/admin/graph?${q}`)
}

export const EDGE_TYPES: EdgeType[] = ['group', 'dm', 'reply', 'mention', 'reaction']

/** Legend: every type has its own colour AND its own dash pattern (and the directed ones an arrowhead). */
export const EDGE_STYLE: Record<EdgeType, { label: string; plural: string; dash: string; directed: boolean; hint: string }> = {
  group: { label: 'Shared group', plural: 'shared groups', dash: '', directed: false, hint: 'In the same private group (not #general or the Suggestion box)' },
  dm: { label: 'Direct messages', plural: 'DM messages', dash: '10 3', directed: false, hint: 'Have a DM together; thicker = more messages' },
  reply: { label: 'Replies', plural: 'replies', dash: '5 4', directed: true, hint: 'Arrow points to the person replied to' },
  mention: { label: '@mentions', plural: 'mentions', dash: '1.5 3.5', directed: true, hint: 'Arrow points to the person mentioned' },
  reaction: { label: 'Reactions', plural: 'reactions', dash: '9 3 2 3', directed: true, hint: 'Arrow points to the author reacted to' },
}
