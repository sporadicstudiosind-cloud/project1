import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all as dbAll, first as dbFirst, overReadBudget, run as dbRun, STATS_PAUSED } from '../db';
import { HttpError, parse, requireAuth, requireStaff } from '../http';
import { audit } from '../settings';

// Social "pattern graph" for the admin console. Port of server/src/routes/graph.js: the SQL and shaping are identical so
// both backends return the same JSON. Counts, ids and timestamps only; never message text. Mounted at /api/admin/graph.
// Community detection, centrality and reciprocity run in the browser (client/src/lib/graphAlgo.ts), so the worker
// spends no CPU on them.
//
// D1 budget per request: cache hit = 1 read of graph_cache + 1 audit insert. Miss = 8 aggregate statements (each edge
// type is ONE GROUP BY, 1 bound param each) + 1 cache upsert + 1 audit insert. Cached per window for an hour in the
// graph_cache table (migration 0025); ?refresh=1 recomputes at most once per 30 seconds per window.

const r = new Hono<AppEnv>();
r.use('*', requireAuth, requireStaff);
r.use('*', async (c, next) => {
  if (!(c.get('perms') ?? []).includes('view_user_graph')) {
    throw new HttpError(403, 'You do not have permission to see the social graph', { permission: 'view_user_graph' });
  }
  await next();
});

type Row = Record<string, any>;

const DAY = 86400000;
const WINDOWS: Record<string, number | null> = { '7d': 7, '30d': 30, '90d': 90, all: null };
const CACHE_MS = 60 * 60 * 1000;
const REFRESH_MIN_MS = 30 * 1000;
/** Above this many people, only the strongest MAX_EDGES links are returned. */
const NODE_CAP = 500;
const MAX_EDGES = 4000;
/** D1 caps a value at ~2 MB; a bigger graph is simply not cached. */
const MAX_CACHE_BYTES = 1_800_000;
const TYPES = ['group', 'dm', 'reply', 'mention', 'reaction'];
const DIRECTED = new Set(['reply', 'mention', 'reaction']);

const num = (v: unknown) => Number(v ?? 0);
const WDAY_OF = "CAST(strftime('%w', created_at / 1000, 'unixepoch') AS INTEGER)";
const HOUR_OF = "CAST(strftime('%H', created_at / 1000, 'unixepoch') AS INTEGER)";

// ---------- SQL (identical in graph.js) ----------

const USERS_SQL = `SELECT id, username, display_name, avatar_url, avatar_color, role, banned_at, suspended_until FROM users WHERE deleted_at IS NULL ORDER BY id`;
const ROLES_SQL = `SELECT ucr.user_id, cr.id, cr.name, cr.symbol, cr.color FROM user_custom_roles ucr
  JOIN custom_roles cr ON cr.id = ucr.role_id ORDER BY cr.position DESC, cr.id`;
const HEAT_SQL = `SELECT user_id, ${WDAY_OF} AS wd, ${HOUR_OF} AS hr, COUNT(*) AS n FROM messages
  WHERE kind = 'user' AND deleted_at IS NULL AND user_id IS NOT NULL AND created_at >= ?1 GROUP BY user_id, wd, hr`;
// Shared non-global groups; membership rows exist only for current members, so the window does not narrow them.
const GROUP_SQL = `SELECT a.user_id AS s, b.user_id AS t, COUNT(*) AS w, MIN(MAX(a.joined_at, b.joined_at)) AS since
  FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id AND b.user_id > a.user_id
  JOIN conversations c ON c.id = a.conversation_id
  WHERE c.type = 'group' AND c.is_global = 0 AND c.global_kind IS NULL GROUP BY a.user_id, b.user_id`;
const DM_SQL = `SELECT a.user_id AS s, b.user_id AS t, COUNT(m.id) AS w FROM conversations c
  JOIN conversation_members a ON a.conversation_id = c.id JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id > a.user_id
  LEFT JOIN messages m ON m.conversation_id = c.id AND m.kind = 'user' AND m.deleted_at IS NULL AND m.created_at >= ?1
  WHERE c.type = 'dm' GROUP BY c.id, a.user_id, b.user_id`;
const REPLY_SQL = `SELECT r.user_id AS s, o.user_id AS t, COUNT(*) AS w FROM messages r JOIN messages o ON o.id = r.reply_to_id
  WHERE r.reply_to_id IS NOT NULL AND r.kind = 'user' AND r.deleted_at IS NULL AND r.created_at >= ?1
    AND r.user_id IS NOT NULL AND o.user_id IS NOT NULL AND r.user_id != o.user_id GROUP BY r.user_id, o.user_id`;
const MENTION_SQL = `SELECT m.user_id AS s, mm.user_id AS t, COUNT(*) AS w FROM message_mentions mm JOIN messages m ON m.id = mm.message_id
  WHERE m.kind = 'user' AND m.deleted_at IS NULL AND m.created_at >= ?1 AND m.user_id IS NOT NULL AND m.user_id != mm.user_id
  GROUP BY m.user_id, mm.user_id`;
const REACTION_SQL = `SELECT r.user_id AS s, m.user_id AS t, COUNT(*) AS w FROM reactions r JOIN messages m ON m.id = r.message_id
  WHERE r.created_at >= ?1 AND m.deleted_at IS NULL AND m.user_id IS NOT NULL AND m.user_id != r.user_id GROUP BY r.user_id, m.user_id`;

// ---------- shaping (identical in graph.js) ----------

function shape(win: string, t: number, rows: Row[][]) {
  const [users, roles, heat, group, dm, reply, mention, reaction] = rows;
  const badges = new Map<number, Row[]>();
  for (const r of roles) {
    if (!badges.has(r.user_id)) badges.set(r.user_id, []);
    badges.get(r.user_id)!.push({ id: r.id, name: r.name, symbol: r.symbol ?? '', color: r.color ?? null });
  }
  const cells = new Map<number, number[][]>();
  for (const r of heat) {
    if (!(r.wd >= 0 && r.wd < 7 && r.hr >= 0 && r.hr < 24)) continue;
    if (!cells.has(r.user_id)) cells.set(r.user_id, Array.from({ length: 7 }, () => Array(24).fill(0)));
    cells.get(r.user_id)![r.wd][r.hr] = num(r.n);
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
  let edges: Row[] = [];
  const add = (type: string, list: Row[], extra: (r: Row, w: number) => Row | null) => {
    for (const r of list) {
      const w = num(r.w);
      if (!ids.has(r.s) || !ids.has(r.t) || r.s === r.t) continue;
      const e = extra(r, w);
      if (!e) continue;
      edges.push({ type, source: r.s, target: r.t, directed: DIRECTED.has(type), ...e });
    }
  };
  add('group', group, (r, w) => ({ weight: w, since: r.since ?? null }));
  const dmPairs = new Map<string, Row>();
  for (const r of dm) { const k = `${r.s}:${r.t}`; dmPairs.set(k, { s: r.s, t: r.t, w: num(dmPairs.get(k)?.w) + num(r.w) }); }
  add('dm', [...dmPairs.values()], (_r, w) => (w > 0 ? { weight: w, messages: w } : win === 'all' ? { weight: 1, messages: 0 } : null));
  add('reply', reply, (_r, w) => ({ weight: w }));
  add('mention', mention, (_r, w) => ({ weight: w }));
  add('reaction', reaction, (_r, w) => ({ weight: w }));
  const total = edges.length;
  let truncated: Row | null = null;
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

async function compute(db: D1Database, win: string) {
  const t = Date.now();
  const days = WINDOWS[win];
  const since = days == null ? 0 : t - days * DAY;
  const q = (sql: string, ...p: unknown[]) => dbAll<Row>(db, sql, ...p);
  const rows = await Promise.all([q(USERS_SQL), q(ROLES_SQL), q(HEAT_SQL, since), q(GROUP_SQL), q(DM_SQL, since), q(REPLY_SQL, since), q(MENTION_SQL, since), q(REACTION_SQL, since)]);
  return shape(win, t, rows);
}

const graphQuery = z.object({
  window: z.enum(['7d', '30d', '90d', 'all']).default('30d'),
  refresh: z.enum(['0', '1', 'true', 'false']).optional(),
  types: z.string().max(80).optional(),
  minWeight: z.coerce.number().int().min(0).max(100000).optional(),
  focus: z.coerce.number().int().positive().optional(),
});
const auditFilters = (p: z.infer<typeof graphQuery>) => ({
  types: p.types ? p.types.split(',').filter((x) => TYPES.includes(x)) : TYPES,
  minWeight: p.minWeight ?? 1,
  focus: p.focus ?? null,
});

r.get('/', async (c) => {
  const raw = Object.fromEntries(Object.entries(c.req.query()).filter(([, v]) => v !== ''));
  const p = parse(graphQuery, raw, 'query');
  const refresh = p.refresh === '1' || p.refresh === 'true';
  const db = c.env.DB;
  const t = Date.now();
  const hit = await dbFirst<{ data: string; computed_at: number }>(db, 'SELECT data, computed_at FROM graph_cache WHERE win = ?', p.window);
  if (hit && refresh && t - hit.computed_at < REFRESH_MIN_MS) {
    const retryAfter = Math.ceil((REFRESH_MIN_MS - (t - hit.computed_at)) / 1000);
    c.header('Retry-After', String(retryAfter));
    throw new HttpError(429, `The graph was refreshed moments ago. Try again in ${retryAfter}s.`, { retryAfter });
  }
  let data: Row | null = null;
  let cached = false;
  if (hit && !refresh && t - hit.computed_at < CACHE_MS) {
    try { data = JSON.parse(hit.data); cached = true; } catch { data = null; }
  }
  if (!data && await overReadBudget(db)) {
    if (!hit) throw new HttpError(503, STATS_PAUSED);
    data = JSON.parse(hit.data); cached = true;
  }
  if (!data) {
    data = await compute(db, p.window);
    const text = JSON.stringify(data);
    if (text.length < MAX_CACHE_BYTES) {
      await dbRun(db, `INSERT INTO graph_cache (win, data, computed_at) VALUES (?1, ?2, ?3)
        ON CONFLICT(win) DO UPDATE SET data = excluded.data, computed_at = excluded.computed_at`, p.window, text, data.generatedAt);
    }
  }
  await audit(c.env, c.get('user').id, 'graph.view', 'graph', null, { window: p.window, ...auditFilters(p), refresh, cached });
  return c.json({ ...data, cached, cacheSeconds: CACHE_MS / 1000, refreshSeconds: REFRESH_MIN_MS / 1000 });
});

export default r;
