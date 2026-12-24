import { permissionsFor } from '../settings';
import { cached } from '../kv-cache';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { all as dbAll, first as dbFirst, overReadBudget, STATS_PAUSED } from '../db';
import { HttpError, idParam, query, requireAuth, requireStaff } from '../http';
import { audit } from '../settings';
import { earnedBadges } from '../themes';
import { loadAi, providerStatus } from '../ai-providers';
import { storageDriver } from '../storage';

// Owner-only safety/review analytics. Port of server/src/routes/analytics.js: the SQL and shaping are identical so both
// backends return the same JSON. Counts, charts and flagged excerpts only; never full message bodies.
// D1 budget: each endpoint runs <= 13 aggregate statements (one Promise.all), no per-row loops, <= 10 bound params.

const r = new Hono<AppEnv>();
r.use('*', requireAuth, requireStaff);
r.use('*', async (c, next) => {
  // Owner always; admins/mods only if the owner grants view_analytics in Roles & permissions.
  if (!(await permissionsFor(c.env, c.get('user'))).includes('view_analytics')) throw new HttpError(403, 'Only the owner can see analytics');
  await next();
});

// D1 free tier: site-wide analytics scan whole tables. Cache GET responses per isolate for a few minutes
// (per-user pages are skipped: they write an audit row when viewed).
const respCache = new Map<string, { at: number; body: unknown }>();
r.use('*', async (c, next) => {
  if (c.req.method !== 'GET' || /\/users?\//.test(c.req.path)) return next();
  const k = c.req.url;
  const hit = respCache.get(k);
  if (hit && Date.now() - hit.at < 10 * 60_000) return c.json(hit.body as any);
  // Shared across isolates via kv_cache (1 hour): one row read instead of the full analytics queries.
  const u = new URL(k);
  const dkey = `an:${u.pathname}${u.search}`;
  const row = await c.env.DB.prepare('SELECT value, expires_at FROM kv_cache WHERE key = ?').bind(dkey).first<{ value: string; expires_at: number }>().catch(() => null);
  const over = !(row && row.expires_at > Date.now()) && await overReadBudget(c.env.DB);
  if (over && !row) throw new HttpError(503, STATS_PAUSED);
  if (row && (over || row.expires_at > Date.now())) { const body = JSON.parse(row.value); respCache.set(k, { at: Date.now(), body }); return c.json(body); }
  await next();
  if (c.res.status === 200 && c.res.headers.get('content-type')?.includes('json')) {
    if (respCache.size > 200) respCache.clear();
    const body = await c.res.clone().json();
    respCache.set(k, { at: Date.now(), body });
    const text = JSON.stringify(body);
    if (text.length < 500_000) await c.env.DB.prepare('INSERT INTO kv_cache(key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at').bind(dkey, text, Date.now() + 60 * 60_000).run().catch(() => null);
  }
});

type Row = Record<string, any>;
type Q = { all: (sql: string, ...p: unknown[]) => Promise<Row[]>; first: (sql: string, ...p: unknown[]) => Promise<any> };
const mk = (db: D1Database): Q => ({ all: (sql, ...p) => dbAll<Row>(db, sql, ...p), first: (sql, ...p) => dbFirst<Row>(db, sql, ...p) });

const DAY = 86400000;
const AUDIT_THROTTLE_MS = 10 * 60 * 1000;
const PAGE = 50;
const HEATMAP_DAYS = 90;
const EXCERPT = 140;


// ---------- shared helpers (identical in analytics.ts) ----------

const utcDayStart = (t: number) => t - (((t % DAY) + DAY) % DAY);
const utcDate = (t: number) => new Date(t).toISOString().slice(0, 10);
const num = (v: unknown) => Number(v ?? 0);
const parseJson = (text: any, fallback: any): any => { try { return JSON.parse(text); } catch { return fallback; } };
const likeTerm = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const DAY_OF = "strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')";
const HOUR_OF = "CAST(strftime('%H', created_at / 1000, 'unixepoch') AS INTEGER)";
const WDAY_OF = "CAST(strftime('%w', created_at / 1000, 'unixepoch') AS INTEGER)";

/** SQL for a conversation's display name: its name, else its members' names joined (minus `excl`, the subject user). */
const convLabel = (c: string, excl?: string | null) => `COALESCE(NULLIF(${c}.name, ''), (SELECT group_concat(dn, ' & ') FROM (SELECT u.display_name AS dn
  FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ${c}.id${excl ? ` AND cm.user_id != ${excl}` : ''}
  ORDER BY u.display_name)), 'Conversation')`;

/** [{date, count}] oldest first, zero-filled, ending at the UTC day of `endMs`. */
function fillDays(rows: Row[], endMs: number, days: number) {
  const by = new Map(rows.map((r) => [r.d, num(r.n)]));
  const start = utcDayStart(endMs) - (days - 1) * DAY;
  return Array.from({ length: days }, (_, i) => { const date = utcDate(start + i * DAY); return { date, count: by.get(date) ?? 0 }; });
}
/** 7 (Sunday..Saturday) x 24 (UTC hour) grid of counts. */
function grid(rows: Row[]) {
  const cells = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of rows) if (r.wd >= 0 && r.wd < 7 && r.hr >= 0 && r.hr < 24) cells[r.wd][r.hr] = num(r.n);
  return { timezone: 'UTC', days: HEATMAP_DAYS, cells };
}
const hourly = (rows: Row[]) => { const out = Array(24).fill(0); for (const r of rows) if (r.hr >= 0 && r.hr < 24) out[r.hr] = num(r.n); return out; };

function shapeFlag(r: Row) {
  const body = String(r.excerpt ?? '');
  return {
    id: r.id,
    messageId: r.message_id ?? null,
    at: r.created_at,
    conversation: r.conversation_id == null ? null : { id: r.conversation_id, name: r.conv_name ?? 'Conversation', type: r.conv_type ?? null },
    author: r.user_id == null ? null : { id: r.user_id, username: r.author_username ?? null, displayName: r.author_name ?? null },
    categories: parseJson(r.categories, []).filter((c: unknown) => typeof c === 'string'),
    severity: r.severity,
    status: r.status,
    source: r.source,
    // The flag-time snapshot only (never the live message), cut to 140 characters.
    excerpt: body.length > EXCERPT ? `${body.slice(0, EXCERPT)}…` : body,
  };
}
const flagsSql = (where: string, excl: string | null) => `SELECT f.id, f.created_at, f.message_id, f.conversation_id, f.user_id, au.username AS author_username,
  au.display_name AS author_name, CASE WHEN c.id IS NULL THEN NULL ELSE ${convLabel('c', excl)} END AS conv_name, c.type AS conv_type,
  f.categories, f.severity, f.status, f.source, substr(f.message_body, 1, ${EXCERPT + 1}) AS excerpt
  FROM moderation_flags f LEFT JOIN conversations c ON c.id = f.conversation_id LEFT JOIN users au ON au.id = f.user_id
  WHERE ${where} ORDER BY f.created_at DESC, f.id DESC LIMIT 50`;

/** One audit row per admin and target per 10 minutes. The check reads the audit log itself, so it holds across isolates. */
async function auditView({ first }: Q, env: Env, adminId: number, targetType: string, targetId: number | null, details: unknown) {
  const t = Date.now();
  const seen = await first(`SELECT 1 AS x FROM audit_log WHERE admin_id = ?1 AND action = 'analytics.view' AND target_type = ?2
    AND target_id IS ?3 AND created_at > ?4 LIMIT 1`, adminId, targetType, targetId, t - AUDIT_THROTTLE_MS);
  if (!seen) await audit(env, adminId, 'analytics.view', targetType, targetId, details);
}

// ---------- per user ----------

const USER_SQL = `SELECT u.id, u.username, u.display_name, u.created_at, u.last_seen, u.role, u.strikes, u.banned_at, u.ban_reason, u.suspended_until,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND kind = 'user' AND deleted_at IS NULL) AS messages,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at > ?2) AS messages7,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at > ?3) AS messages30,
  (SELECT MIN(created_at) FROM messages WHERE user_id = ?1 AND kind = 'user') AS first_message,
  (SELECT MAX(created_at) FROM messages WHERE user_id = ?1 AND kind = 'user') AS last_message,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND deleted_at IS NOT NULL) AS deleted,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND attachment_type LIKE 'image/%' AND attachment_url NOT LIKE 'https://static.klipy.com/%') AS photos,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND attachment_url LIKE 'https://static.klipy.com/%') AS gifs,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND attachment_type LIKE 'audio/%') AS voice,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND command IS NOT NULL) AS commands,
  (SELECT AVG(LENGTH(body)) FROM messages WHERE user_id = ?1 AND kind = 'user' AND deleted_at IS NULL AND body != '') AS avg_len,
  (SELECT COUNT(*) FROM message_edits WHERE editor_id = ?1) AS edits,
  (SELECT COUNT(*) FROM reactions WHERE user_id = ?1) AS reactions_given,
  (SELECT COUNT(*) FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.user_id = ?1 AND r.user_id != ?1) AS reactions_received,
  (SELECT COUNT(*) FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = ?1 AND c.type = 'dm') AS dms,
  (SELECT COUNT(*) FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = ?1 AND c.type = 'group' AND c.is_global = 0) AS groups_in,
  (SELECT COUNT(*) FROM conversations WHERE created_by = ?1 AND type = 'group') AS groups_started,
  (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != ?1 AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = ?1 AND kind = 'user')) AS people,
  (SELECT COUNT(*) FROM message_mentions mm JOIN messages m ON m.id = mm.message_id WHERE m.user_id = ?1 AND mm.user_id != ?1) AS mentions_sent,
  (SELECT COUNT(*) FROM message_mentions mm JOIN messages m ON m.id = mm.message_id WHERE mm.user_id = ?1 AND m.user_id != ?1) AS mentions_received,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND reply_to_id IS NOT NULL) AS replies_sent,
  (SELECT COUNT(*) FROM messages r JOIN messages o ON o.id = r.reply_to_id WHERE o.user_id = ?1 AND r.user_id != ?1) AS replies_received,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1) AS flags_total,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1 AND status = 'open') AS flags_open,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1 AND status = 'upheld') AS flags_upheld,
  (SELECT COUNT(*) FROM moderation_flags WHERE reporter_id = ?1) AS reports_filed,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1 AND source = 'report') AS reports_against,
  (SELECT COUNT(*) FROM blocks WHERE blocker_id = ?1) AS blocks_given,
  (SELECT COUNT(*) FROM blocks WHERE blocked_id = ?1) AS blocks_received,
  (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ?1) AS push_subs,
  (SELECT COUNT(*) FROM scheduled_messages WHERE user_id = ?1) AS scheduled
FROM users u WHERE u.id = ?1`;

const USER_DAILY_SQL = `SELECT ${DAY_OF} AS d, COUNT(*) AS n FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at >= ?2 GROUP BY d`;
const USER_HEAT_SQL = `SELECT ${WDAY_OF} AS wd, ${HOUR_OF} AS hr, COUNT(*) AS n FROM messages
  WHERE user_id = ?1 AND kind = 'user' AND created_at >= ?2 GROUP BY wd, hr`;
const USER_TOP_CONV_SQL = `SELECT m.conversation_id AS id, c.type, c.is_global, c.global_kind, ${convLabel('c', '?1')} AS name, COUNT(*) AS n
  FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ?1 AND m.kind = 'user'
  GROUP BY m.conversation_id ORDER BY n DESC, m.conversation_id LIMIT 5`;
// Mutual conversation partners: messages both of you wrote in the conversations you share (the suggestion box is left out).
const USER_TOP_PEOPLE_SQL = `SELECT u.id, u.username, u.display_name, SUM(mine.n + t.n) AS n
  FROM (SELECT conversation_id, COUNT(*) AS n FROM messages WHERE user_id = ?1 AND kind = 'user' GROUP BY conversation_id) mine
  JOIN conversations c ON c.id = mine.conversation_id AND c.is_global = 0
  JOIN (SELECT conversation_id, user_id, COUNT(*) AS n FROM messages WHERE kind = 'user' AND user_id != ?1
        AND conversation_id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?1) GROUP BY conversation_id, user_id) t
    ON t.conversation_id = mine.conversation_id
  JOIN users u ON u.id = t.user_id
  GROUP BY u.id ORDER BY n DESC, u.id LIMIT 5`;
const HISTORY_ACTIONS = ['user.ban', 'user.unban', 'user.suspend', 'user.unsuspend', 'user.role', 'user.edit', 'user.reset_strikes', 'user.theme_grant', 'user.warning', 'user.reset_password', 'user.logout_all'];
const USER_HISTORY_SQL = `SELECT a.id, a.created_at, a.action, a.details, a.admin_id, u.display_name AS admin_name FROM audit_log a
  LEFT JOIN users u ON u.id = a.admin_id WHERE a.target_type = 'user' AND a.target_id = ?1
  AND a.action IN (SELECT value FROM json_each(?2)) ORDER BY a.created_at DESC, a.id DESC LIMIT 50`;

const clip = (v: unknown, n = 60) => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; };
function shapeHistory(r: Row) {
  const d = parseJson(r.details, {}) ?? {};
  let detail: string | null = null;
  if (r.action === 'user.role') detail = `${d.from ?? '?'} → ${d.to ?? '?'}`;
  else if (r.action === 'user.edit' && d.changes && typeof d.changes === 'object') {
    detail = Object.entries(d.changes).map(([k, v]) => (Array.isArray(v) ? `${k}: ${clip(v[0], 30)} → ${clip(v[1], 30)}` : k)).join('; ').slice(0, 160);
  } else if (r.action === 'user.suspend' && d.until) detail = `until ${utcDate(Number(d.until))}`;
  else if (r.action === 'user.theme_grant') detail = `${d.granted === false ? 'revoked' : 'granted'} ${clip(d.themeId, 40)}`;
  else if (r.action === 'user.reset_strikes') detail = `${num(d.dismissed)} flags dismissed`;
  return {
    id: r.id, at: r.created_at, action: r.action,
    by: r.admin_id == null ? null : { id: r.admin_id, name: r.admin_name ?? null },
    reason: typeof d.reason === 'string' && d.reason ? clip(d.reason, 200) : null,
    detail,
  };
}

async function userAnalytics({ all, first }: Q, uid: number, earned: (id: number) => Promise<string[]>) {
  const t = Date.now();
  const [row, daily, heat, topConv, topPeople, flags, history, badges] = await Promise.all([
    first(USER_SQL, uid, t - 7 * DAY, t - 30 * DAY),
    all(USER_DAILY_SQL, uid, utcDayStart(t) - 29 * DAY),
    all(USER_HEAT_SQL, uid, t - HEATMAP_DAYS * DAY),
    all(USER_TOP_CONV_SQL, uid),
    all(USER_TOP_PEOPLE_SQL, uid),
    all(flagsSql('f.user_id = ?1', '?1'), uid),
    all(USER_HISTORY_SQL, uid, JSON.stringify(HISTORY_ACTIONS)),
    earned(uid),
  ]);
  if (!row) return null;
  const status = row.banned_at ? 'banned' : row.suspended_until && row.suspended_until > t ? 'suspended' : 'active';
  return {
    user: {
      id: row.id, username: row.username, displayName: row.display_name, createdAt: row.created_at, lastSeen: row.last_seen ?? null,
      role: row.role, strikes: row.strikes ?? 0, status, bannedAt: row.banned_at ?? null, banReason: row.ban_reason ?? null,
      suspendedUntil: row.suspended_until && row.suspended_until > t ? row.suspended_until : null,
    },
    messages: {
      total: num(row.messages), last7: num(row.messages7), last30: num(row.messages30), firstAt: row.first_message ?? null, lastAt: row.last_message ?? null,
      deleted: num(row.deleted), edits: num(row.edits), commands: num(row.commands), avgLength: Math.round(num(row.avg_len) * 10) / 10,
    },
    media: { photos: num(row.photos), gifs: num(row.gifs), voice: num(row.voice) },
    reactions: { given: num(row.reactions_given), received: num(row.reactions_received) },
    social: { people: num(row.people), dms: num(row.dms), groups: num(row.groups_in), groupsStarted: num(row.groups_started) },
    mentions: { sent: num(row.mentions_sent), received: num(row.mentions_received) },
    replies: { sent: num(row.replies_sent), received: num(row.replies_received) },
    moderation: { flags: num(row.flags_total), open: num(row.flags_open), upheld: num(row.flags_upheld) },
    reports: { filed: num(row.reports_filed), against: num(row.reports_against) },
    blocks: { given: num(row.blocks_given), received: num(row.blocks_received) },
    devices: { pushSubscriptions: num(row.push_subs), scheduledPending: num(row.scheduled) },
    badges,
    daily30: fillDays(daily, t, 30),
    heatmap: grid(heat),
    topConversations: topConv.map((c) => ({ id: c.id, type: c.type, name: c.name, isSuggestionBox: c.global_kind === 'suggestions', isGeneral: c.global_kind === 'general', count: num(c.n) })),
    topPeople: topPeople.map((p) => ({ id: p.id, username: p.username, displayName: p.display_name, count: num(p.n) })),
    flags: flags.map(shapeFlag),
    history: history.map(shapeHistory),
  };
}

// ---------- site-wide ----------

const TOTALS_SQL = `SELECT
  (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL) AS users,
  (SELECT COUNT(*) FROM users WHERE banned_at IS NOT NULL) AS banned,
  (SELECT COUNT(*) FROM users WHERE created_at >= ?4) AS new_users,
  act.active_today, act.active_7, act.active_30,
  (SELECT COUNT(*) FROM conversations WHERE type = 'group' AND is_global = 0) AS groups,
  (SELECT COUNT(*) FROM conversations WHERE type = 'dm') AS dms
  FROM (SELECT COUNT(DISTINCT CASE WHEN created_at >= ?1 THEN user_id END) AS active_today,
    COUNT(DISTINCT CASE WHEN created_at >= ?2 THEN user_id END) AS active_7, COUNT(DISTINCT user_id) AS active_30
    FROM messages INDEXED BY idx_messages_created WHERE kind = 'user' AND created_at >= ?3) act`; // one pass, not three
// One pass over messages for every message-level total.
const MSG_TOTALS_SQL = `SELECT SUM(kind = 'user') AS messages, SUM(kind = 'user' AND created_at >= ?1) AS period,
  SUM(attachment_url IS NOT NULL AND attachment_url NOT LIKE 'https://static.klipy.com/%') AS files,
  SUM(attachment_type LIKE 'audio/%') AS voice FROM messages`;
const MOD_SQL = `SELECT COUNT(*) AS total, SUM(status = 'open') AS open, SUM(status = 'upheld') AS upheld, SUM(status = 'dismissed') AS dismissed,
  SUM(source = 'ai') AS s_ai, SUM(source = 'report') AS s_report, SUM(source = 'admin') AS s_admin,
  SUM(severity = 'low') AS v_low, SUM(severity = 'medium') AS v_medium, SUM(severity = 'high') AS v_high,
  (SELECT COUNT(*) FROM moderation_flags WHERE status = 'open') AS open_all FROM moderation_flags WHERE created_at >= ?1`;
const MOD_CAT_SQL = `SELECT j.value AS k, COUNT(*) AS n FROM moderation_flags f,
  json_each(CASE WHEN json_valid(f.categories) THEN f.categories ELSE '[]' END) j WHERE f.created_at >= ?1 GROUP BY k ORDER BY n DESC, k LIMIT 30`;
const TOP_USERS_SQL = `SELECT m.user_id AS id, u.username, u.display_name, COUNT(*) AS n,
  (SELECT COUNT(*) FROM moderation_flags f WHERE f.user_id = m.user_id AND f.created_at >= ?1) AS flags
  FROM messages m INDEXED BY idx_messages_created JOIN users u ON u.id = m.user_id WHERE m.created_at >= ?1 AND m.kind = 'user'
  GROUP BY m.user_id ORDER BY n DESC, m.user_id LIMIT 10`;
const TOP_CONVS_SQL = `SELECT m.conversation_id AS id, c.type, c.is_global, c.global_kind, ${convLabel('c')} AS name, COUNT(*) AS n,
  (SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = m.conversation_id AND f.created_at >= ?1) AS flags
  FROM messages m INDEXED BY idx_messages_created JOIN conversations c ON c.id = m.conversation_id WHERE m.created_at >= ?1 AND m.kind = 'user'
  GROUP BY m.conversation_id ORDER BY n DESC, m.conversation_id LIMIT 10`;

async function overview({ all, first }: Q, days: number, extras: () => Promise<any>) {
  const t = Date.now();
  const start = utcDayStart(t) - (days - 1) * DAY;
  const [tot, msg, byDay, signups, flagsDay, auditDay, hours, topUsers, topConvs, mod, cats, ex] = await Promise.all([
    first(TOTALS_SQL, utcDayStart(t), t - 7 * DAY, t - 30 * DAY, start),
    first(MSG_TOTALS_SQL, start),
    all(`SELECT ${DAY_OF} AS d, COUNT(*) AS n FROM messages WHERE kind = 'user' AND created_at >= ?1 GROUP BY d`, start),
    all(`SELECT ${DAY_OF} AS d, COUNT(*) AS n FROM users WHERE created_at >= ?1 GROUP BY d`, start),
    all(`SELECT ${DAY_OF} AS d, COUNT(*) AS n FROM moderation_flags WHERE created_at >= ?1 GROUP BY d`, start),
    all(`SELECT ${DAY_OF} AS d, COUNT(*) AS n FROM audit_log WHERE created_at >= ?1 GROUP BY d`, start),
    all(`SELECT ${HOUR_OF} AS hr, COUNT(*) AS n FROM messages WHERE kind = 'user' AND created_at >= ?1 GROUP BY hr`, start),
    all(TOP_USERS_SQL, start),
    all(TOP_CONVS_SQL, start),
    first(MOD_SQL, start),
    all(MOD_CAT_SQL, start),
    extras(),
  ]);
  return {
    days,
    since: start,
    totals: {
      users: num(tot.users), bannedUsers: num(tot.banned), newUsers: num(tot.new_users),
      activeToday: num(tot.active_today), active7: num(tot.active_7), active30: num(tot.active_30),
      messages: num(msg.messages), messagesPeriod: num(msg.period), groups: num(tot.groups), dms: num(tot.dms),
      files: num(msg.files), storedBytes: ex.storedBytes, voiceNotes: num(msg.voice), blocklist: ex.blocklist,
    },
    signupsPerDay: fillDays(signups, t, days),
    messagesPerDay: fillDays(byDay, t, days),
    flagsPerDay: fillDays(flagsDay, t, days),
    auditPerDay: fillDays(auditDay, t, days),
    hourly: hourly(hours),
    topUsers: topUsers.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, count: num(u.n), flags: num(u.flags) })),
    topConversations: topConvs.map((c) => ({ id: c.id, type: c.type, name: c.name, isSuggestionBox: c.global_kind === 'suggestions', isGeneral: c.global_kind === 'general', count: num(c.n), flags: num(c.flags) })),
    moderation: {
      total: num(mod.total), open: num(mod.open), upheld: num(mod.upheld), dismissed: num(mod.dismissed), openAllTime: num(mod.open_all),
      bySource: { ai: num(mod.s_ai), report: num(mod.s_report), admin: num(mod.s_admin) },
      bySeverity: { low: num(mod.v_low), medium: num(mod.v_medium), high: num(mod.v_high) },
      byCategory: cats.map((c) => ({ category: String(c.k), count: num(c.n) })),
    },
    aiUsage: ex.aiUsage,
  };
}

// ---------- per conversation ----------

const SORTS: Record<string, string> = {
  active: 'period_n DESC, c.id DESC',
  recent: 'last_at IS NULL, last_at DESC, c.id DESC',
  members: 'members DESC, c.id DESC',
  flags: 'flags DESC, open_flags DESC, c.id DESC',
  created: 'c.created_at DESC, c.id DESC',
};
const listQuery = z.object({
  sort: z.enum(['active', 'recent', 'members', 'flags', 'created']).default('active'),
  days: z.coerce.number().int().refine((n) => [7, 30, 90].includes(n), 'must be 7, 30 or 90').default(30),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
const overviewQuery = z.object({
  days: z.coerce.number().int().refine((n) => [7, 30, 90].includes(n), 'must be 7, 30 or 90').default(30),
});

async function conversationList({ all, first }: Q, { sort, days, q, page }: { sort: keyof typeof SORTS; days: number; q?: string; page: number }) {
  const t = Date.now();
  const start = utcDayStart(t) - (days - 1) * DAY;
  const like = q ? likeTerm(q) : null;
  const where = like
    ? `WHERE (c.name LIKE ?2 ESCAPE '\\' OR EXISTS (SELECT 1 FROM conversation_members cm JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id = c.id AND (u.display_name LIKE ?2 ESCAPE '\\' OR u.username LIKE ?2 ESCAPE '\\')))`
    : 'WHERE ?2 IS NULL';
  const [rows, tot] = await Promise.all([
    all(`SELECT c.id, c.type, c.is_global, c.global_kind, c.created_at, ${convLabel('c')} AS name,
      (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS members,
      COALESCE(p.n, 0) AS period_n,
      (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id AND m.kind = 'user' ORDER BY m.id DESC LIMIT 1) AS last_at,
      (SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id) AS flags,
      (SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id AND f.status = 'open') AS open_flags
      FROM conversations c
      LEFT JOIN (SELECT conversation_id, COUNT(*) AS n FROM messages INDEXED BY idx_messages_created WHERE created_at >= ?1 AND kind = 'user' GROUP BY conversation_id) p ON p.conversation_id = c.id
      ${where} ORDER BY ${SORTS[sort]} LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, start, like),
    first(`SELECT COUNT(*) AS n FROM conversations c ${where}`, start, like),
  ]);
  return {
    days, sort, page, pageSize: PAGE, total: num(tot?.n),
    conversations: rows.map((r) => ({
      id: r.id, type: r.type, name: r.name, isSuggestionBox: r.global_kind === 'suggestions', isGeneral: r.global_kind === 'general', members: num(r.members), messages: num(r.period_n),
      lastActivity: r.last_at ?? null, flags: num(r.flags), openFlags: num(r.open_flags), createdAt: r.created_at,
    })),
  };
}

const CONV_SQL = `SELECT c.id, c.type, c.is_global, c.global_kind, c.created_at, c.created_by, c.theme, c.theme_by_staff, c.slow_mode_seconds, ${convLabel('c')} AS name,
  cu.display_name AS creator_name, (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS members,
  (SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id) AS flags,
  (SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id AND f.status = 'open') AS open_flags
  FROM conversations c LEFT JOIN users cu ON cu.id = c.created_by WHERE c.id = ?1`;
const CONV_MSG_SQL = `SELECT SUM(kind = 'user') AS total, SUM(kind = 'user' AND created_at >= ?2) AS last30, MIN(CASE WHEN kind = 'user' THEN created_at END) AS first_at,
  MAX(CASE WHEN kind = 'user' THEN created_at END) AS last_at, SUM(deleted_at IS NOT NULL) AS deleted,
  SUM(pinned_at IS NOT NULL AND deleted_at IS NULL) AS pinned,
  SUM(attachment_type LIKE 'image/%' AND attachment_url NOT LIKE 'https://static.klipy.com/%') AS photos,
  SUM(attachment_url LIKE 'https://static.klipy.com/%') AS gifs, SUM(attachment_type LIKE 'audio/%') AS voice,
  SUM(attachment_url IS NOT NULL AND attachment_url NOT LIKE 'https://static.klipy.com/%' AND attachment_type NOT LIKE 'image/%' AND attachment_type NOT LIKE 'audio/%') AS other_files
  FROM messages WHERE conversation_id = ?1`;

async function conversationDetail({ all, first }: Q, id: number) {
  const t = Date.now();
  const [c, msg, reactions, members, posters, flagCounts, daily, heat, flags] = await Promise.all([
    first(CONV_SQL, id),
    first(CONV_MSG_SQL, id, utcDayStart(t) - 29 * DAY),
    first('SELECT COUNT(*) AS n FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.conversation_id = ?1', id),
    all(`SELECT cm.user_id, u.username, u.display_name, cm.role, cm.joined_at, u.banned_at FROM conversation_members cm
      JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?1 ORDER BY cm.joined_at, cm.user_id LIMIT 200`, id),
    all(`SELECT m.user_id, u.username, u.display_name, COUNT(*) AS n, MAX(m.created_at) AS last_at FROM messages m JOIN users u ON u.id = m.user_id
      WHERE m.conversation_id = ?1 AND m.kind = 'user' GROUP BY m.user_id ORDER BY n DESC, m.user_id LIMIT 200`, id),
    all('SELECT user_id, COUNT(*) AS n FROM moderation_flags WHERE conversation_id = ?1 GROUP BY user_id', id),
    all(`SELECT ${DAY_OF} AS d, COUNT(*) AS n FROM messages WHERE conversation_id = ?1 AND kind = 'user' AND created_at >= ?2 GROUP BY d`, id, utcDayStart(t) - 29 * DAY),
    all(`SELECT ${WDAY_OF} AS wd, ${HOUR_OF} AS hr, COUNT(*) AS n FROM messages WHERE conversation_id = ?1 AND kind = 'user' AND created_at >= ?2 GROUP BY wd, hr`, id, t - HEATMAP_DAYS * DAY),
    all(flagsSql('f.conversation_id = ?1', null), id),
  ]);
  if (!c) return null;
  const postN = new Map<number, Row>(posters.map((p) => [p.user_id, p]));
  const flagN = new Map<number, number>(flagCounts.map((f) => [f.user_id, num(f.n)]));
  return {
    conversation: {
      id: c.id, type: c.type, name: c.name, isSuggestionBox: c.global_kind === 'suggestions', isGeneral: c.global_kind === 'general', createdAt: c.created_at,
      createdBy: c.created_by == null ? null : { id: c.created_by, name: c.creator_name ?? null },
      theme: c.theme ?? null, themeByStaff: !!c.theme_by_staff, slowModeSeconds: num(c.slow_mode_seconds), memberCount: num(c.members),
    },
    counts: {
      messages: num(msg.total), last30: num(msg.last30), firstAt: msg.first_at ?? null, lastAt: msg.last_at ?? null,
      deleted: num(msg.deleted), pinned: num(msg.pinned), reactions: num(reactions?.n),
    },
    media: { photos: num(msg.photos), gifs: num(msg.gifs), voice: num(msg.voice), otherFiles: num(msg.other_files) },
    members: members.map((m) => ({
      id: m.user_id, username: m.username, displayName: m.display_name, role: m.role, joinedAt: m.joined_at, banned: !!m.banned_at,
      messages: num(postN.get(m.user_id)?.n), lastMessageAt: postN.get(m.user_id)?.last_at ?? null, flags: flagN.get(m.user_id) ?? 0,
    })),
    topPosters: posters.slice(0, 5).map((p) => ({ id: p.user_id, username: p.username, displayName: p.display_name, count: num(p.n) })),
    daily30: fillDays(daily, t, 30),
    heatmap: grid(heat),
    moderation: { flags: num(c.flags), open: num(c.open_flags) },
    flags: flags.map(shapeFlag),
  };
}

// ---------- backend-specific extras ----------

async function extras(env: Env, q: Q) {
  const [bl, bytes, ai] = await Promise.all([
    q.first("SELECT value FROM settings WHERE key = 'blocklist'"),
    storageDriver(env) === 'd1' ? q.first('SELECT COALESCE(SUM(size), 0) AS n FROM files') : Promise.resolve(null),
    loadAi(env),
  ]);
  const list = (() => { try { return JSON.parse(bl?.value ?? '[]'); } catch { return []; } })();
  const providers = providerStatus(env, ai).providers as Record<string, any>;
  return {
    // Object storage (R2/S3) cannot be summed cheaply: null means "not measured".
    storedBytes: bytes ? num(bytes.n) : null,
    blocklist: Array.isArray(list) ? list.length : 0,
    aiUsage: Object.entries(providers).map(([provider, v]) => ({ provider, label: v.label, usedToday: num(v.usedToday), dailyLimit: num(v.dailyLimit), configured: !!v.configured })),
  };
}

// ---------- routes ----------
const AN_TTL = 60 * 60_000;

r.get('/overview', async (c) => {
  const q = mk(c.env.DB);
  const { days } = query(c, overviewQuery);
  // Cached 10 min across isolates: the weekday/hour heatmap alone reads every message in the window.
  const out = await cached(c.env.DB, `an:ov:${days}`, AN_TTL, () => overview(q, days, () => extras(c.env, q)));
  await auditView(q, c.env, c.get('user').id, 'analytics_overview', null, { days });
  return c.json(out);
});

r.get('/conversations', async (c) => {
  const q = mk(c.env.DB);
  const lq = query(c, listQuery);
  const out = await cached(c.env.DB, `an:cl:${JSON.stringify(lq)}`, AN_TTL, () => conversationList(q, lq));
  await auditView(q, c.env, c.get('user').id, 'analytics_conversations', null, {});
  return c.json(out);
});

r.get('/conversations/:id', async (c) => {
  const q = mk(c.env.DB);
  const id = idParam(c, 'id');
  const out = await cached(c.env.DB, `an:cd:${id}`, AN_TTL, () => conversationDetail(q, id));
  if (!out) throw new HttpError(404, 'Conversation not found');
  await auditView(q, c.env, c.get('user').id, 'conversation', id, { analytics: true });
  return c.json(out);
});

r.get('/users/:id', async (c) => {
  const q = mk(c.env.DB);
  const id = idParam(c, 'id');
  const out = await cached(c.env.DB, `an:u:${id}`, 60 * 60_000, async () => {
    if (await overReadBudget(c.env.DB)) throw new HttpError(503, STATS_PAUSED);
    return userAnalytics(q, id, (uid) => earnedBadges(c.env, uid));
  });
  if (!out) throw new HttpError(404, 'User not found');
  await auditView(q, c.env, c.get('user').id, 'user', id, { analytics: true });
  return c.json(out);
});

export default r;
