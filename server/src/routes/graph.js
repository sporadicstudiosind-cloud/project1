import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth, requireStaff, HttpError } from '../middleware.js';
import { audit } from '../settings.js';
import { can } from '../permissions.js';

// Social "pattern graph" for the admin console: who interacts with whom. Mounted at /api/admin/graph.
// Counts, ids and timestamps only: no message body, attachment or reaction emoji ever leaves this file.
// The SQL and shaping are mirrored 1:1 in worker/src/routes/graph.ts so both backends return identical JSON.
// Community detection, centrality and reciprocity run client-side (client/src/lib/graphAlgo.ts, tested in
// server/test/graph.test.js) so toggling edge types recomputes them without another request.
//
// D1 budget: one compute is 8 aggregate statements (each edge type is ONE GROUP BY), 1 bound param each. The result is
// cached per window for 10 minutes; ?refresh=1 recomputes, at most once per 30 seconds per window.
//
//   GET /api/admin/graph?window=7d|30d|90d|all[&refresh=1][&types=..&minWeight=..&focus=..]   view_user_graph
//   (types/minWeight/focus are the viewer's client-side filters, recorded in the audit entry only)

const router = Router();
router.use(requireAuth, requireStaff);
router.use((req, _res, next) => {
  if (!can(req.user, 'view_user_graph')) return next(new HttpError(403, 'You do not have permission to see the social graph', { permission: 'view_user_graph' }));
  next();
});

const DAY = 86400000;
const WINDOWS = { '7d': 7, '30d': 30, '90d': 90, all: null };
export const CACHE_MS = 10 * 60 * 1000;
export const REFRESH_MIN_MS = 30 * 1000;
/** Above this many people, only the strongest MAX_EDGES links are returned. */
export const NODE_CAP = 500;
export const MAX_EDGES = 4000;
const TYPES = ['group', 'dm', 'reply', 'mention', 'reaction'];
const DIRECTED = new Set(['reply', 'mention', 'reaction']);

const num = (v) => Number(v ?? 0);
const WDAY_OF = "CAST(strftime('%w', created_at / 1000, 'unixepoch') AS INTEGER)";
const HOUR_OF = "CAST(strftime('%H', created_at / 1000, 'unixepoch') AS INTEGER)";

// ---------- SQL (identical in graph.ts) ----------

const USERS_SQL = `SELECT id, username, display_name, avatar_url, avatar_color, role, banned_at, suspended_until FROM users ORDER BY id`;
const ROLES_SQL = `SELECT ucr.user_id, cr.id, cr.name, cr.symbol, cr.color FROM user_custom_roles ucr
  JOIN custom_roles cr ON cr.id = ucr.role_id ORDER BY cr.position DESC, cr.id`;
// Messages per person per UTC weekday x hour in the window (the node size fallback and the heatmap).
const HEAT_SQL = `SELECT user_id, ${WDAY_OF} AS wd, ${HOUR_OF} AS hr, COUNT(*) AS n FROM messages
  WHERE kind = 'user' AND deleted_at IS NULL AND user_id IS NOT NULL AND created_at >= ?1 GROUP BY user_id, wd, hr`;
// Shared non-global groups (#general and the Suggestion box would link everyone to everyone). Membership rows exist only
// for current members, so every current shared group overlaps any window that ends now: the window does not narrow it.
// `since` is when the pair first shared a group (the later of the two joined_at values, earliest over their groups).
const GROUP_SQL = `SELECT a.user_id AS s, b.user_id AS t, COUNT(*) AS w, MIN(MAX(a.joined_at, b.joined_at)) AS since
  FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id AND b.user_id > a.user_id
  JOIN conversations c ON c.id = a.conversation_id
  WHERE c.type = 'group' AND c.is_global = 0 AND c.global_kind IS NULL GROUP BY a.user_id, b.user_id`;
// One row per DM: its two members and the messages either sent in the window.
const DM_SQL = `SELECT a.user_id AS s, b.user_id AS t, COUNT(m.id) AS w FROM conversations c
  JOIN conversation_members a ON a.conversation_id = c.id JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id > a.user_id
  LEFT JOIN messages m ON m.conversation_id = c.id AND m.kind = 'user' AND m.deleted_at IS NULL AND m.created_at >= ?1
  WHERE c.type = 'dm' GROUP BY c.id, a.user_id, b.user_id`;
// A (the replier) -> B (the author of the message replied to). Global channels count here.
const REPLY_SQL = `SELECT r.user_id AS s, o.user_id AS t, COUNT(*) AS w FROM messages r JOIN messages o ON o.id = r.reply_to_id
  WHERE r.reply_to_id IS NOT NULL AND r.kind = 'user' AND r.deleted_at IS NULL AND r.created_at >= ?1
    AND r.user_id IS NOT NULL AND o.user_id IS NOT NULL AND r.user_id != o.user_id GROUP BY r.user_id, o.user_id`;
// A (the author) -> B (the person @mentioned).
const MENTION_SQL = `SELECT m.user_id AS s, mm.user_id AS t, COUNT(*) AS w FROM message_mentions mm JOIN messages m ON m.id = mm.message_id
  WHERE m.kind = 'user' AND m.deleted_at IS NULL AND m.created_at >= ?1 AND m.user_id IS NOT NULL AND m.user_id != mm.user_id
  GROUP BY m.user_id, mm.user_id`;
// A (the reactor) -> B (the author of the message), by reaction time.
const REACTION_SQL = `SELECT r.user_id AS s, m.user_id AS t, COUNT(*) AS w FROM reactions r JOIN messages m ON m.id = r.message_id
  WHERE r.created_at >= ?1 AND m.deleted_at IS NULL AND m.user_id IS NOT NULL AND m.user_id != r.user_id GROUP BY r.user_id, m.user_id`;

// ---------- shaping (identical in graph.ts) ----------

function shape(win, t, rows) {
  const [users, roles, heat, group, dm, reply, mention, reaction] = rows;
  const badges = new Map();
  for (const r of roles) {
    if (!badges.has(r.user_id)) badges.set(r.user_id, []);
    badges.get(r.user_id).push({ id: r.id, name: r.name, symbol: r.symbol ?? '', color: r.color ?? null });
  }
  const cells = new Map();
  for (const r of heat) {
    if (!(r.wd >= 0 && r.wd < 7 && r.hr >= 0 && r.hr < 24)) continue;
    if (!cells.has(r.user_id)) cells.set(r.user_id, Array.from({ length: 7 }, () => Array(24).fill(0)));
    cells.get(r.user_id)[r.wd][r.hr] = num(r.n);
  }
  const ids = new Set(users.map((u) => u.id));
  const nodes = users.map((u) => {
    const h = cells.get(u.id) ?? null;
    return {
      id: u.id, username: u.username, displayName: u.display_name, avatarUrl: u.avatar_url ?? null, avatarColor: u.avatar_color ?? null,
      role: u.role ?? 'user', customRoles: badges.get(u.id) ?? [], banned: !!u.banned_at, suspended: !!(u.suspended_until && u.suspended_until > t),
      messages: h ? h.flat().reduce((a, b) => a + b, 0) : 0,
      heatmap: h,
    };
  });
  let edges = [];
  const add = (type, list, extra) => {
    for (const r of list) {
      const w = num(r.w);
      if (!ids.has(r.s) || !ids.has(r.t) || r.s === r.t) continue;
      const e = extra(r, w);
      if (!e) continue;
      edges.push({ type, source: r.s, target: r.t, directed: DIRECTED.has(type), ...e });
    }
  };
  add('group', group, (r, w) => ({ weight: w, since: r.since ?? null }));
  // DMs: in a time window, only DMs with messages in it; with window=all every DM counts (weight = messages, min 1).
  const dmPairs = new Map();
  for (const r of dm) { const k = `${r.s}:${r.t}`; dmPairs.set(k, { s: r.s, t: r.t, w: num(dmPairs.get(k)?.w) + num(r.w) }); }
  add('dm', [...dmPairs.values()], (r, w) => (w > 0 ? { weight: w, messages: w } : win === 'all' ? { weight: 1, messages: 0 } : null));
  add('reply', reply, (_r, w) => ({ weight: w }));
  add('mention', mention, (_r, w) => ({ weight: w }));
  add('reaction', reaction, (_r, w) => ({ weight: w }));
  const total = edges.length;
  let truncated = null;
  if (nodes.length > NODE_CAP && edges.length > MAX_EDGES) {
    edges = edges.sort((a, b) => b.weight - a.weight || TYPES.indexOf(a.type) - TYPES.indexOf(b.type)).slice(0, MAX_EDGES);
    truncated = { total, kept: edges.length, reason: `More than ${NODE_CAP} people: only the ${MAX_EDGES} strongest links are shown.` };
  }
  edges.sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.source - b.source || a.target - b.target);
  const days = WINDOWS[win];
  return {
    window: win, since: days == null ? null : t - days * DAY, generatedAt: t, timezone: 'UTC',
    types: TYPES, nodes, edges, truncated,
  };
}

async function compute(win) {
  const t = Date.now();
  const days = WINDOWS[win];
  const since = days == null ? 0 : t - days * DAY;
  const q = (sql, ...p) => db.prepare(sql).all(...p);
  const rows = [q(USERS_SQL), q(ROLES_SQL), q(HEAT_SQL, since), q(GROUP_SQL), q(DM_SQL, since), q(REPLY_SQL, since), q(MENTION_SQL, since), q(REACTION_SQL, since)];
  return shape(win, t, rows);
}

// ---------- cache (Node: in memory; the worker keeps it in the graph_cache table) ----------

const cache = new Map(); // window -> { at, data }
/** Tests: forget every cached graph. */
export function clearGraphCache() { cache.clear(); }

const graphQuery = z.object({
  window: z.enum(['7d', '30d', '90d', 'all']).default('30d'),
  refresh: z.enum(['0', '1', 'true', 'false']).optional(),
  types: z.string().max(80).optional(),
  minWeight: z.coerce.number().int().min(0).max(100000).optional(),
  focus: z.coerce.number().int().positive().optional(),
});
function parseQuery(query) {
  const cleaned = Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== ''));
  const r = graphQuery.safeParse(cleaned);
  if (!r.success) { const i = r.error.issues[0]; throw new HttpError(400, `${i.path.join('.') || 'query'}: ${i.message}`); }
  return r.data;
}
/** The filters the viewer had on, for the audit entry (unknown type names dropped). */
const auditFilters = (p) => ({
  types: p.types ? p.types.split(',').filter((x) => TYPES.includes(x)) : TYPES,
  minWeight: p.minWeight ?? 1,
  focus: p.focus ?? null,
});

router.get('/', async (req, res) => {
  const p = parseQuery(req.query);
  const refresh = p.refresh === '1' || p.refresh === 'true';
  const t = Date.now();
  const hit = cache.get(p.window);
  let data;
  let cached = false;
  if (hit && refresh && t - hit.at < REFRESH_MIN_MS) {
    const retryAfter = Math.ceil((REFRESH_MIN_MS - (t - hit.at)) / 1000);
    throw new HttpError(429, `The graph was refreshed moments ago. Try again in ${retryAfter}s.`, { retryAfter });
  }
  if (hit && !refresh && t - hit.at < CACHE_MS) { data = hit.data; cached = true; }
  else { data = await compute(p.window); cache.set(p.window, { at: data.generatedAt, data }); }
  audit(req.user.id, 'graph.view', 'graph', null, { window: p.window, ...auditFilters(p), refresh, cached });
  res.json({ ...data, cached, cacheSeconds: CACHE_MS / 1000, refreshSeconds: REFRESH_MIN_MS / 1000 });
});

export default router;
