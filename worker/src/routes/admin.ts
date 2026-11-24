import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env, UserRow } from '../env';
import { all, batch, first, now, run, stmt } from '../db';
import { body, query, idParam, HttpError, later, requireAdmin, requireAuth, online, type Ctx } from '../http';
import { hub, disconnectUser, emitToConversation, emitToUser, emitToUsers, conversationMemberIds } from '../hub';
import { hashPassword } from '../security';
import {
  recomputeStrikes, serializeFlags, moderationStatus, testConnection, moderationStats, emitMessages, strikesStmt,
} from '../moderation';
import { toPublicUser, toMe, serializeMessages, serializeMessageRow, perMemberConversations } from '../serialize';
import {
  getSetting, getAllSettings, getPublicSettings, audit, announcementWindowOpen, type BlocklistEntry,
} from '../settings';
import { matchBlocklist, isSafeRegex } from '../blocklist';

// Port of server/src/routes/admin.js. Mounted at /api/admin by index.ts; every route requires an authenticated admin.
// Differences from Node: D1 has no interactive transactions, so each `tx(() => ...)` becomes one D1 `batch` (atomic),
// with reads done first. Bulk operations use one statement over a json_each() list, never one statement per row.
// Presence comes from the hub snapshot. Realtime fan-out runs after the response (later()).

const r = new Hono<AppEnv>();
r.use('*', requireAuth, requireAdmin);

const PAGE_SIZE = 50;
const CSV_MAX = 5000;          // CSV exports are capped so one request stays inside the free-plan CPU budget
const DAY = 86400e3;
// Throttle for the view_conversation audit: one entry per admin per conversation per hour (in-memory per isolate).
const VIEW_AUDIT_MS = 60 * 60 * 1000;
const viewLog = new Map<string, number>();
const SECRET_SETTINGS = new Set(['openrouter_api_key', 'gemini_api_key']);
const PROVIDERS = ['workers_ai', 'openrouter', 'gemini'] as const;

// ---------- helpers ----------

const offsetOf = (page: number) => (page - 1) * PAGE_SIZE;
// Escape LIKE wildcards so user input is matched literally.
const likeTerm = (s: string) => `%${s.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
const LIKE_ESCAPE = "ESCAPE '\\'";
const utcDayStart = (t: number) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const utcDate = (t: number) => new Date(t).toISOString().slice(0, 10);
const today = () => utcDate(Date.now());

function parseJson(text: string, fallback: unknown) {
  try { return JSON.parse(text); } catch { return fallback; }
}

// Query-string helpers: an empty parameter (`?adminId=`) counts as absent.
const emptyToUndef = (v: unknown) => (v === '' || v === null ? undefined : v);
const optPositiveInt = z.preprocess(emptyToUndef, z.coerce.number().int().positive().optional());
const optTime = z.preprocess((v) => {
  if (v === '' || v === null || v === undefined) return undefined;
  const s = String(v);
  return /^\d+$/.test(s) ? Number(s) : Date.parse(s); // epoch ms, or any Date-parsable string
}, z.number().int().nonnegative().optional());
const daysField = (def: number, max: number) => z.coerce.number().int().min(1).max(max).default(def);

const userRow = (db: D1Database, id: number) => first<UserRow>(db, 'SELECT * FROM users WHERE id = ?', id);
const msgRow = (db: D1Database, id: number) => first<any>(db, 'SELECT * FROM messages WHERE id = ?', id);
const userWithCount = (db: D1Database, id: number) => first<any>(db, `SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
  FROM users u WHERE u.id = ?`, id);
const countActiveAdmins = async (db: D1Database, exceptId: number) =>
  Number((await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND banned_at IS NULL AND id != ?", exceptId))?.n ?? 0);

/** AdminUser: the public user plus moderation/account fields. */
function adminUser(u: any, on: Set<number>) {
  return {
    ...toPublicUser(u, on),
    status: u.status,
    readReceipts: u.read_receipts !== 0,
    createdAt: u.created_at,
    bannedAt: u.banned_at ?? null,
    banReason: u.ban_reason ?? null,
    suspendedUntil: u.suspended_until ?? null,
    strikes: u.strikes ?? 0,
    messageCount: u.message_count ?? 0,
    lastSeen: u.last_seen ?? null,
  };
}

// Flags joined with their message so serializeFlags can report messageHidden without another query.
const flagSelect = `SELECT f.*, m.hidden_at AS msg_hidden_at
  FROM moderation_flags f LEFT JOIN messages m ON m.id = f.message_id`;

// A flag still keeps a message hidden if it is an open/upheld AI or admin flag, or an upheld user report.
const BLOCKING = `((f.source IN ('ai','admin') AND f.status IN ('open','upheld')) OR (f.source = 'report' AND f.status = 'upheld'))`;
// Un-hide condition used in UPDATE messages ... WHERE <id clause> AND NO_BLOCKING (same rule as Node's unhideIfClear).
const NO_BLOCKING = `NOT EXISTS (SELECT 1 FROM moderation_flags f WHERE f.message_id = messages.id AND ${BLOCKING})`;
const UNHIDE_SET = `hidden_at = NULL, moderation_status = CASE WHEN moderation_status = 'flagged' THEN 'clean' ELSE moderation_status END`;

/** Same row as server audit(); built as a statement so it can ride in a batch with the change it records. */
const auditStmt = (env: Env, adminId: number | null, action: string, targetType: string | null = null,
  targetId: number | null = null, details: unknown = {}) =>
  stmt(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    adminId, action, targetType, targetId, JSON.stringify(details), now());

/** Sends the non-admin view of a message to its conversation (after a delete/hide). */
async function broadcastMessage(env: Env, on: Set<number>, conversationId: number, messageId: number) {
  const row = await msgRow(env.DB, messageId);
  if (row) await emitToConversation(env, conversationId, 'message:updated', await serializeMessageRow(env, row, null, on));
}

// CSV: RFC 4180 quoting, plus a leading apostrophe on text that spreadsheets would read as a formula.
function csvCell(v: unknown) {
  if (v == null) return '';
  let s = typeof v === 'string' ? v : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvText = (header: string[], rows: unknown[][]) =>
  [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
const csvDownload = (c: Ctx, text: string, filename: string) => c.body(text, 200, {
  'content-type': 'text/csv; charset=utf-8',
  'content-disposition': `attachment; filename="${filename}"`,
  'cache-control': 'no-store',
});

// ---------- schemas ----------

const pageField = z.coerce.number().int().min(1).default(1);
const formatField = z.enum(['json', 'csv']).default('json');
const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'banned', 'suspended', 'flagged', 'admins']).default('all'),
  page: pageField,
  format: formatField,
});
const flagsQuery = z.object({
  status: z.enum(['open', 'upheld', 'dismissed', 'all']).default('open'),
  page: pageField,
  source: z.preprocess(emptyToUndef, z.enum(['ai', 'report', 'admin']).optional()),
  severity: z.preprocess(emptyToUndef, z.enum(['low', 'medium', 'high']).optional()),
  category: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
});
const conversationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: pageField,
});
const messagesQuery = z.object({
  before: optPositiveInt,
  after: optPositiveInt,
  around: optPositiveInt,
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const auditQuery = z.object({
  page: pageField,
  action: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
  adminId: optPositiveInt,
  from: optTime,
  to: optTime,
  format: formatField,
});

const patchUserSchema = z.strictObject({
  role: z.enum(['user', 'admin']).optional(),
  banned: z.boolean().optional(),
  banReason: z.string().trim().max(500).nullable().optional(),
  suspendedUntil: z.number().int().positive().nullable().optional(),
  resetStrikes: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
});
const resetPasswordSchema = z.strictObject({ newPassword: z.string().min(8).max(128) });
const reviewSchema = z.strictObject({ action: z.enum(['uphold', 'dismiss', 'reopen']) });
const bulkReviewSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(['uphold', 'dismiss']),
});
const bulkUsersSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(['ban', 'unban', 'suspend', 'unsuspend', 'logout']),
  reason: z.string().trim().max(500).optional(),
  hours: z.number().int().min(1).max(8760).optional(),
});
const noteSchema = z.strictObject({
  body: z.string().trim().min(1).max(2000),
  kind: z.enum(['note', 'warning']).default('note'),
});
const inviteSchema = z.strictObject({
  maxUses: z.number().int().min(1).max(100000).nullable().optional(),
  expiresInHours: z.number().int().min(1).max(8760).nullable().optional(),
  note: z.string().trim().max(200).optional(),
});
const blocklistTestSchema = z.strictObject({ text: z.string().max(5000) });
const broadcastSchema = z.strictObject({ text: z.string().trim().min(1).max(500) });

// Regex entries must compile, be at most 200 characters and avoid nested quantifiers (isSafeRegex, shared with the matcher).
const blocklistEntry = z.strictObject({
  id: z.union([z.string().trim().min(1).max(64), z.number().int()]),
  pattern: z.string().trim().min(1).max(200),
  isRegex: z.boolean(),
  action: z.enum(['flag', 'block']),
  severity: z.enum(['low', 'medium', 'high']),
}).refine((e) => !e.isRegex || isSafeRegex(e.pattern), {
  message: 'invalid regular expression (max 200 characters, no nested quantifiers)',
  path: ['pattern'],
});
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color').or(z.literal(''));

const settingsSchema = z.strictObject({
  moderation_enabled: z.boolean().optional(),
  openrouter_api_key: z.string().trim().max(200).optional(), // write-only
  moderation_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  moderation_mode: z.enum(['async', 'block']).optional(),
  hide_flagged: z.boolean().optional(),
  strike_threshold: z.number().int().min(0).max(100).optional(),
  suspension_hours: z.number().int().min(1).max(8760).optional(),
  ban_threshold: z.number().int().min(0).max(100).optional(),
  announcement: z.string().trim().max(500).optional(),
  announcement_starts_at: z.number().int().nonnegative().nullable().optional(),
  announcement_ends_at: z.number().int().nonnegative().nullable().optional(),
  registration_open: z.boolean().optional(),
  registration_mode: z.enum(['open', 'invite', 'closed']).optional(),
  moderation_provider: z.enum(['workers_ai', 'openrouter', 'gemini']).optional(),
  moderation_fallback: z.boolean().optional(),
  gemini_api_key: z.string().trim().max(200).optional(), // write-only
  gemini_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  workers_ai_model: z.string().trim().min(1).max(120).regex(/^[@\w.\-/:]+$/, 'invalid model id').optional(),
  workers_ai_daily_limit: z.number().int().min(0).max(1000000).optional(),
  openrouter_daily_limit: z.number().int().min(0).max(1000000).optional(),
  gemini_daily_limit: z.number().int().min(0).max(1000000).optional(),
  openrouter_zero_retention: z.boolean().optional(),
  moderation_batch_size: z.number().int().min(1).max(25).optional(),
  moderation_batch_wait_seconds: z.number().int().min(0).max(300).optional(),
  blocklist: z.array(blocklistEntry).max(200).optional(),
  maintenance_mode: z.boolean().optional(),
  maintenance_message: z.string().trim().max(300).optional(),
  app_name: z.string().trim().min(1).max(40).optional(),
  accent_color: hexColor.optional(),
  welcome_message: z.string().trim().max(500).optional(),
});

// ---------- stats ----------

// GET /stats. "Today" is UTC midnight (Workers have no local timezone).
r.get('/stats', async (c) => {
  const db = c.env.DB;
  const startOfToday = utcDayStart(Date.now());
  const [s, on] = await Promise.all([
    first<Record<string, number>>(db, `SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM users WHERE banned_at IS NOT NULL) AS bannedUsers,
        (SELECT COUNT(*) FROM users WHERE suspended_until > ?) AS suspendedUsers,
        (SELECT COUNT(*) FROM conversations) AS conversations,
        (SELECT COUNT(*) FROM messages) AS messages,
        (SELECT COUNT(*) FROM messages WHERE created_at >= ?) AS messagesToday,
        (SELECT COUNT(*) FROM moderation_flags WHERE status = 'open') AS openFlags,
        (SELECT COUNT(*) FROM moderation_flags WHERE created_at >= ?) AS flagsToday`,
      now(), startOfToday, startOfToday),
    online(c),
  ]);
  const n = (k: string) => Number(s?.[k] ?? 0);
  return c.json({
    users: n('users'),
    bannedUsers: n('bannedUsers'),
    suspendedUsers: n('suspendedUsers'),
    conversations: n('conversations'),
    messages: n('messages'),
    messagesToday: n('messagesToday'),
    openFlags: n('openFlags'),
    flagsToday: n('flagsToday'),
    onlineUsers: on.size,
  });
});

// GET /stats/activity?days=14 -> one row per UTC day, oldest first. Three GROUP BY queries, no per-day loop.
r.get('/stats/activity', async (c) => {
  const db = c.env.DB;
  const { days } = query(c, z.object({ days: daysField(14, 365) }));
  const start = utcDayStart(Date.now()) - (days - 1) * DAY;
  const dayOf = "strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')";
  const [msgs, signups, flags] = await Promise.all([
    all<any>(db, `SELECT ${dayOf} AS d, COUNT(*) AS messages, COUNT(DISTINCT user_id) AS activeUsers
      FROM messages WHERE created_at >= ? GROUP BY d`, start),
    all<any>(db, `SELECT ${dayOf} AS d, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY d`, start),
    all<any>(db, `SELECT ${dayOf} AS d, COUNT(*) AS n FROM moderation_flags WHERE created_at >= ? GROUP BY d`, start),
  ]);
  const msgBy = new Map(msgs.map((x) => [x.d, x]));
  const signBy = new Map(signups.map((x) => [x.d, x]));
  const flagBy = new Map(flags.map((x) => [x.d, x]));
  const out: { date: string; messages: number; signups: number; flags: number; activeUsers: number }[] = [];
  for (let i = 0; i < days; i++) {
    const date = utcDate(start + i * DAY);
    const m = msgBy.get(date);
    out.push({
      date,
      messages: Number(m?.messages ?? 0),
      signups: Number(signBy.get(date)?.n ?? 0),
      flags: Number(flagBy.get(date)?.n ?? 0),
      activeUsers: Number(m?.activeUsers ?? 0),
    });
  }
  return c.json({ days: out });
});

// ---------- users ----------

// GET /users?q=&filter=&page=&format=json|csv
r.get('/users', async (c) => {
  const db = c.env.DB;
  const { q, filter, page, format } = query(c, usersQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push(`(u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})`);
    params.push(likeTerm(q), likeTerm(q));
  }
  if (filter === 'banned') where.push('u.banned_at IS NOT NULL');
  if (filter === 'suspended') { where.push('u.suspended_until > ?'); params.push(now()); }
  if (filter === 'flagged') where.push("EXISTS (SELECT 1 FROM moderation_flags f WHERE f.user_id = u.id AND f.status != 'dismissed')");
  if (filter === 'admins') where.push("u.role = 'admin'");
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  if (format === 'csv') {
    // Account fields only: password hashes and tokens are never selected.
    const rows = await all<any>(db, `SELECT u.id, u.username, u.display_name, u.role, u.created_at, u.banned_at, u.ban_reason,
        u.suspended_until, u.strikes, u.last_seen, COALESCE(mc.n, 0) AS message_count
      FROM users u LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM messages GROUP BY user_id) mc ON mc.user_id = u.id
      ${whereSql} ORDER BY u.id DESC LIMIT ?`, ...params, CSV_MAX);
    const text = csvText(['id', 'username', 'displayName', 'role', 'createdAt', 'bannedAt', 'banReason', 'suspendedUntil',
      'strikes', 'messageCount', 'lastSeen'], rows.map((u) => [
      u.id, u.username, u.display_name, u.role, iso(u.created_at), iso(u.banned_at), u.ban_reason ?? '',
      iso(u.suspended_until), u.strikes ?? 0, u.message_count, iso(u.last_seen),
    ]));
    return csvDownload(c, text, `users-${today()}.csv`);
  }

  const [tot, rows, on] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM users u ${whereSql}`, ...params),
    all<any>(db, `SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
      FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(page)),
    online(c),
  ]);
  return c.json({ users: rows.map((u) => adminUser(u, on)), total: Number(tot?.n ?? 0) });
});

const iso = (ms: number | null | undefined) => (ms == null ? '' : new Date(ms).toISOString());

// Notes of one user, newest first (shared by GET /users/:id and GET /users/:id/notes).
const noteOut = (n: any) => ({
  id: n.id,
  userId: n.user_id,
  kind: n.kind,
  body: n.body,
  createdAt: n.created_at,
  admin: n.admin_id != null ? { id: n.admin_id, displayName: n.admin_name ?? '' } : null,
});
const notesOf = (db: D1Database, uid: number) => all<any>(db,
  `SELECT n.*, u.display_name AS admin_name FROM user_notes n LEFT JOIN users u ON u.id = n.admin_id
    WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 200`, uid);

// GET /users/:id
r.get('/users/:id', async (c) => {
  const db = c.env.DB;
  const uid = idParam(c, 'id');
  const [row, on] = await Promise.all([userWithCount(db, uid), online(c)]);
  if (!row) throw new HttpError(404, 'User not found');
  const [flagRows, convRows, noteRows] = await Promise.all([
    all<any>(db, `${flagSelect} WHERE f.user_id = ? ORDER BY f.id DESC LIMIT 100`, uid),
    all<any>(db, `SELECT c.id, c.type, c.name,
        (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) AS member_count
      FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ? ORDER BY c.updated_at DESC`, uid),
    notesOf(db, uid),
  ]);
  return c.json({
    user: adminUser(row, on),
    flags: await serializeFlags(c.env, flagRows),
    conversations: convRows.map((cv) => ({ id: cv.id, type: cv.type, name: cv.name, memberCount: cv.member_count })),
    notes: noteRows.map(noteOut),
  });
});

// PATCH /users/:id
// resetStrikes: strikes become 0 and every non-dismissed flag of the user is marked dismissed
// (reviewedBy = acting admin); messages hidden only by those flags are un-hidden.
r.patch('/users/:id', async (c) => {
  const b = await body(c, patchUserSchema);
  const env = c.env;
  const db = env.DB;
  const uid = idParam(c, 'id');
  const adminId = c.get('user').id;
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  const self = uid === adminId;
  const roleChange = b.role !== undefined && b.role !== target.role;
  const wasBanned = target.banned_at != null;
  const willBan = b.banned === true && !wasBanned;
  const willUnban = b.banned === false && wasBanned;

  if (self && roleChange) throw new HttpError(400, 'You cannot change your own role');
  if (self && b.banned === true) throw new HttpError(400, 'You cannot ban yourself');
  if (self && b.suspendedUntil) throw new HttpError(400, 'You cannot suspend yourself');
  // Defensive: the acting admin is always an active admin and self-changes are refused above.
  const losesActiveAdmin = target.role === 'admin' && !wasBanned && (willBan || (roleChange && b.role !== 'admin'));
  if (losesActiveAdmin && (await countActiveAdmins(db, uid)) === 0) throw new HttpError(400, 'Cannot remove the last active admin');

  // Reads needed to decide the writes happen first; every write then goes in one atomic batch.
  const writes: D1PreparedStatement[] = [];
  if (roleChange) {
    writes.push(stmt(db, 'UPDATE users SET role = ? WHERE id = ?', b.role, uid));
    writes.push(auditStmt(env, adminId, 'user.role', 'user', uid, { from: target.role, to: b.role }));
  }
  if (willBan) {
    writes.push(stmt(db, 'UPDATE users SET banned_at = ?, ban_reason = ?, token_version = token_version + 1 WHERE id = ?', now(), b.banReason ?? '', uid));
    writes.push(auditStmt(env, adminId, 'user.ban', 'user', uid, { reason: b.banReason ?? '' }));
  } else if (willUnban) {
    writes.push(stmt(db, 'UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?', uid));
    writes.push(auditStmt(env, adminId, 'user.unban', 'user', uid, {}));
  } else if (wasBanned && b.banReason !== undefined) {
    writes.push(stmt(db, 'UPDATE users SET ban_reason = ? WHERE id = ?', b.banReason, uid));
  }
  if (b.suspendedUntil !== undefined) {
    writes.push(stmt(db, 'UPDATE users SET suspended_until = ? WHERE id = ?', b.suspendedUntil, uid));
    writes.push(auditStmt(env, adminId, b.suspendedUntil ? 'user.suspend' : 'user.unsuspend', 'user', uid, { until: b.suspendedUntil }));
  }
  if (b.resetStrikes) {
    const open = await all<{ id: number }>(db, "SELECT id FROM moderation_flags WHERE user_id = ? AND status != 'dismissed'", uid);
    const t = now();
    if (open.length) {
      writes.push(stmt(db, "UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE user_id = ? AND status != 'dismissed'", adminId, t, uid));
      // Messages of the flags dismissed just above (identified by this batch's timestamp) un-hide unless still held.
      writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id IN (
          SELECT message_id FROM moderation_flags WHERE user_id = ? AND status = 'dismissed' AND reviewed_at = ? AND reviewed_by = ?
        ) AND ${NO_BLOCKING}`, uid, t, adminId));
    }
    writes.push(stmt(db, 'UPDATE users SET strikes = 0 WHERE id = ?', uid));
    writes.push(auditStmt(env, adminId, 'user.reset_strikes', 'user', uid, { dismissed: open.length }));
  }
  if (b.displayName !== undefined) {
    writes.push(stmt(db, 'UPDATE users SET display_name = ? WHERE id = ?', b.displayName, uid));
    writes.push(auditStmt(env, adminId, 'user.rename', 'user', uid, { displayName: b.displayName }));
  }
  if (writes.length) await batch(db, writes);

  if (willBan) await disconnectUser(env, uid);
  const [updated, on] = await Promise.all([userWithCount(db, uid), online(c)]);
  if (!updated) throw new HttpError(404, 'User not found');
  await emitToUser(env, uid, 'account:updated', toMe(updated, on));
  return c.json(adminUser(updated, on));
});

// POST /users/bulk {ids, action: ban|unban|suspend|unsuspend|logout, reason?, hours?} -> {users}
// One UPDATE and one audit INSERT ... SELECT over the id list; one account:updated emit carrying per-user payloads.
r.post('/users/bulk', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, bulkUsersSchema);
  const admin = c.get('user');
  const ids = [...new Set(b.ids)];
  if (ids.includes(admin.id)) throw new HttpError(400, 'You cannot apply a bulk action to yourself');
  const J = JSON.stringify(ids);
  const t = now();
  const reason = b.reason ?? '';
  const IN = '(SELECT value FROM json_each(?))';
  let update: D1PreparedStatement;
  let auditAction: string;
  let details: Record<string, unknown> = { bulk: true };
  switch (b.action) {
    case 'ban':
      update = stmt(db, `UPDATE users SET banned_at = COALESCE(banned_at, ?), ban_reason = CASE WHEN banned_at IS NULL THEN ? ELSE ban_reason END,
          token_version = token_version + 1 WHERE id IN ${IN}`, t, reason, J);
      auditAction = 'user.ban';
      details = { ...details, reason };
      break;
    case 'unban':
      update = stmt(db, `UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id IN ${IN}`, J);
      auditAction = 'user.unban';
      break;
    case 'suspend': {
      const until = t + (b.hours ?? 24) * 3600e3;
      update = stmt(db, `UPDATE users SET suspended_until = ? WHERE id IN ${IN}`, until, J);
      auditAction = 'user.suspend';
      details = { ...details, until };
      break;
    }
    case 'unsuspend':
      update = stmt(db, `UPDATE users SET suspended_until = NULL WHERE id IN ${IN}`, J);
      auditAction = 'user.unsuspend';
      break;
    case 'logout':
      update = stmt(db, `UPDATE users SET token_version = token_version + 1 WHERE id IN ${IN}`, J);
      auditAction = 'user.logout_all';
      break;
  }
  await batch(db, [
    update,
    stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
      SELECT ?, ?, 'user', value, ?, ? FROM json_each(?) WHERE value IN (SELECT id FROM users)`,
      admin.id, auditAction, JSON.stringify(details), t, J),
  ]);

  const rows = await all<any>(db, `SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
    FROM users u WHERE u.id IN ${IN}`, J);
  const on = await online(c);
  const byId = new Map(rows.map((u) => [u.id, u]));
  const perUser: Record<number, unknown> = {};
  for (const u of rows) perUser[u.id] = toMe(u, on);
  await emitToUsers(env, rows.map((u) => u.id), 'account:updated', null, perUser);
  if (b.action === 'ban' || b.action === 'logout') {
    // Close the open sockets after the response (one hub call per user).
    const banned = rows.map((u) => u.id);
    later(c, (async () => { for (const id of banned) await disconnectUser(env, id); })());
  }
  return c.json({ users: ids.filter((id) => byId.has(id)).map((id) => adminUser(byId.get(id), on)) });
});

// DELETE /users/:id
// Mirrors routes/auth.js DELETE /account: the user's memberships/messages go via FK cascade; if they owned a group
// with members left and no other owner, the oldest remaining member is promoted; groups left empty are dropped.
r.delete('/users/:id', async (c) => {
  const env = c.env;
  const db = env.DB;
  const uid = idParam(c, 'id');
  const adminId = c.get('user').id;
  if (uid === adminId) throw new HttpError(400, 'You cannot delete your own account here');
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  const isActiveAdmin = target.role === 'admin' && target.banned_at == null;
  if (isActiveAdmin && (await countActiveAdmins(db, uid)) === 0) throw new HttpError(400, 'Cannot remove the last active admin');

  // Conversations that will still have members after the delete (their members get a refreshed view below).
  const survivors = await all<{ id: number }>(db, `SELECT cm.conversation_id AS id FROM conversation_members cm
    WHERE cm.user_id = ? AND EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = cm.conversation_id AND y.user_id != ?)`, uid, uid);
  const on = await online(c);

  await batch(db, [
    // 1. Promote the oldest other member in each group this user owned, when no other owner remains.
    stmt(db, `UPDATE conversation_members SET role = 'owner'
      WHERE conversation_id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ? AND role = 'owner')
        AND user_id != ?
        AND user_id = (SELECT x.user_id FROM conversation_members x WHERE x.conversation_id = conversation_members.conversation_id
          AND x.user_id != ? ORDER BY x.joined_at, x.user_id LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = conversation_members.conversation_id
          AND y.role = 'owner' AND y.user_id != ?)`, uid, uid, uid, uid),
    // 2. Drop groups/DMs that have no other member (before the user row, and so their memberships, are gone).
    stmt(db, `DELETE FROM conversations WHERE id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?)
      AND NOT EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = conversations.id AND y.user_id != ?)`, uid, uid),
    // 3. Cascades remove memberships, messages, reactions for this user.
    stmt(db, 'DELETE FROM users WHERE id = ?', uid),
    auditStmt(env, adminId, 'user.delete', 'user', uid, { username: target.username }),
  ]);

  await disconnectUser(env, uid);
  // Refresh each surviving conversation for its remaining members (one serialization per conversation, after the response).
  later(c, (async () => {
    for (const { id: cid } of survivors) {
      const ids = await conversationMemberIds(env, cid);
      await emitToUsers(env, ids, 'conversation:updated', null, await perMemberConversations(env, cid, ids, on));
    }
  })());
  return c.body(null, 204);
});

// POST /users/:id/reset-password
r.post('/users/:id/reset-password', async (c) => {
  const env = c.env;
  const b = await body(c, resetPasswordSchema);
  const uid = idParam(c, 'id');
  const adminId = c.get('user').id;
  if (!(await first(env.DB, 'SELECT id FROM users WHERE id = ?', uid))) throw new HttpError(404, 'User not found');
  const hash = await hashPassword(b.newPassword);
  await batch(env.DB, [
    stmt(env.DB, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', hash, uid),
    auditStmt(env, adminId, 'user.reset_password', 'user', uid, {}),
  ]);
  await disconnectUser(env, uid);
  return c.body(null, 204);
});

// POST /users/:id/logout-all: bumps token_version (every existing session stops working) and closes its sockets.
r.post('/users/:id/logout-all', async (c) => {
  const env = c.env;
  const db = env.DB;
  const uid = idParam(c, 'id');
  const admin = c.get('user');
  if (uid === admin.id) throw new HttpError(400, 'You cannot log yourself out here');
  if (!(await first(db, 'SELECT id FROM users WHERE id = ?', uid))) throw new HttpError(404, 'User not found');
  await batch(db, [
    stmt(db, 'UPDATE users SET token_version = token_version + 1 WHERE id = ?', uid),
    auditStmt(env, admin.id, 'user.logout_all', 'user', uid, {}),
  ]);
  await disconnectUser(env, uid);
  return c.body(null, 204);
});

// ---------- user notes and warnings ----------

// GET /users/:id/notes -> {notes}
r.get('/users/:id/notes', async (c) => {
  const uid = idParam(c, 'id');
  if (!(await first(c.env.DB, 'SELECT id FROM users WHERE id = ?', uid))) throw new HttpError(404, 'User not found');
  return c.json({ notes: (await notesOf(c.env.DB, uid)).map(noteOut) });
});

// POST /users/:id/notes {body, kind: 'note'|'warning'} -> 201 {note}. A warning is also pushed to the user live.
r.post('/users/:id/notes', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, noteSchema);
  const uid = idParam(c, 'id');
  const admin = c.get('user');
  if (!(await first(db, 'SELECT id FROM users WHERE id = ?', uid))) throw new HttpError(404, 'User not found');
  const t = now();
  const [ins] = await batch(db, [
    stmt(db, `INSERT INTO user_notes (user_id, admin_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *`,
      uid, admin.id, b.kind, b.body, t),
    auditStmt(env, admin.id, b.kind === 'warning' ? 'user.warning' : 'user.note', 'user', uid, { kind: b.kind }),
  ]);
  const row = (ins as unknown as { results?: any[] }).results?.[0];
  if (!row) throw new HttpError(500, 'Internal server error');
  if (b.kind === 'warning') await emitToUser(env, uid, 'account:warning', { body: b.body, at: t });
  return c.json({ note: noteOut({ ...row, admin_name: admin.display_name }) }, 201);
});

// DELETE /notes/:noteId -> 204
r.delete('/notes/:noteId', async (c) => {
  const env = c.env;
  const nid = idParam(c, 'noteId');
  const note = await first<{ id: number; user_id: number; kind: string }>(env.DB,
    'SELECT id, user_id, kind FROM user_notes WHERE id = ?', nid);
  if (!note) throw new HttpError(404, 'Note not found');
  await batch(env.DB, [
    stmt(env.DB, 'DELETE FROM user_notes WHERE id = ?', nid),
    auditStmt(env, c.get('user').id, 'note.delete', 'user', note.user_id, { noteId: nid, kind: note.kind }),
  ]);
  return c.body(null, 204);
});

// ---------- invites ----------

const INVITE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 10 url-safe characters. Bytes >= 248 are rejected so every character is equally likely (248 = 4 * 62). */
function newInviteCode() {
  const out: string[] = [];
  while (out.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < 10) out.push(INVITE_ALPHABET[b % 62]);
    }
  }
  return out.join('');
}
const inviteOut = (x: any, t = now()) => ({
  code: x.code,
  note: x.note ?? '',
  maxUses: x.max_uses ?? null,
  uses: Number(x.uses ?? 0),
  expiresAt: x.expires_at ?? null,
  createdAt: x.created_at,
  createdBy: x.created_by != null ? { id: x.created_by, displayName: x.creator_name ?? '' } : null,
  active: (x.expires_at == null || x.expires_at > t) && (x.max_uses == null || x.uses < x.max_uses),
});

// GET /invites -> {invites} newest first
r.get('/invites', async (c) => {
  const rows = await all<any>(c.env.DB, `SELECT i.*, u.display_name AS creator_name FROM invites i
    LEFT JOIN users u ON u.id = i.created_by ORDER BY i.created_at DESC, i.code LIMIT 200`);
  const t = now();
  return c.json({ invites: rows.map((x) => inviteOut(x, t)) });
});

// POST /invites {maxUses?, expiresInHours?, note?} -> 201 {invite}
r.post('/invites', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, inviteSchema);
  const admin = c.get('user');
  const t = now();
  const expiresAt = b.expiresInHours ? t + b.expiresInHours * 3600e3 : null;
  const maxUses = b.maxUses ?? null;
  const note = (b.note ?? '').trim();
  let row: any = null;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    try {
      row = await stmt(db, `INSERT INTO invites (code, created_by, note, max_uses, uses, expires_at, created_at)
        VALUES (?, ?, ?, ?, 0, ?, ?) RETURNING *`, newInviteCode(), admin.id, note, maxUses, expiresAt, t).first<any>();
    } catch (e) {
      if (!/UNIQUE constraint failed/.test((e as Error).message)) throw e; // astronomically rare code clash: retry
    }
  }
  if (!row) throw new HttpError(500, 'Could not create an invite, please try again');
  await audit(env, admin.id, 'invite.create', 'invite', null, { code: row.code, maxUses, expiresAt, note });
  return c.json({ invite: inviteOut({ ...row, creator_name: admin.display_name }, t) }, 201);
});

// DELETE /invites/:code -> 204 (revokes the code)
r.delete('/invites/:code', async (c) => {
  const env = c.env;
  const code = c.req.param('code');
  const res = await run(env.DB, 'DELETE FROM invites WHERE code = ?', code);
  if (!res.changes) throw new HttpError(404, 'Invite not found');
  await audit(env, c.get('user').id, 'invite.delete', 'invite', null, { code });
  return c.body(null, 204);
});

// ---------- blocklist ----------

// POST /blocklist/test {text} -> {matches:[{id, pattern, action}]} against the saved blocklist
r.post('/blocklist/test', async (c) => {
  const { text } = await body(c, blocklistTestSchema);
  const entries = (await getSetting(c.env, 'blocklist')) as BlocklistEntry[];
  const matches = matchBlocklist(text, entries).map((m) => ({ id: m.id, pattern: m.pattern, action: m.action }));
  return c.json({ matches });
});

// ---------- conversations ----------

// GET /conversations?q=&page=
r.get('/conversations', async (c) => {
  const db = c.env.DB;
  const { q, page } = query(c, conversationsQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    const like = likeTerm(q);
    where.push(`(c.name LIKE ? ${LIKE_ESCAPE} OR EXISTS (
      SELECT 1 FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = c.id AND (u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})))`);
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM conversations c ${whereSql}`, ...params),
    all<any>(db, `SELECT c.id, c.type, c.name, c.created_at, c.updated_at,
        (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS member_count,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
        (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at
      FROM conversations c ${whereSql} ORDER BY c.updated_at DESC, c.id DESC LIMIT ? OFFSET ?`,
      ...params, PAGE_SIZE, offsetOf(page)),
  ]);
  // Members for the whole page in one query (not one per row).
  const ids = rows.map((x) => x.id);
  const members = ids.length ? await all<any>(db, `SELECT cm.conversation_id, u.id, u.username, u.display_name
      FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id IN (SELECT value FROM json_each(?)) ORDER BY cm.joined_at, u.id`, JSON.stringify(ids)) : [];
  const membersBy = new Map<number, any[]>();
  for (const m of members) {
    if (!membersBy.has(m.conversation_id)) membersBy.set(m.conversation_id, []);
    membersBy.get(m.conversation_id)!.push({ id: m.id, username: m.username, displayName: m.display_name });
  }
  return c.json({
    conversations: rows.map((cv) => ({
      id: cv.id,
      type: cv.type,
      name: cv.name,
      createdAt: cv.created_at,
      updatedAt: cv.updated_at,
      memberCount: cv.member_count,
      messageCount: cv.message_count,
      lastMessageAt: cv.last_message_at ?? null,
      members: membersBy.get(cv.id) ?? [],
    })),
    total: Number(tot?.n ?? 0),
  });
});

// GET /conversations/:id/messages?before=|after=|around= &limit=
// Admins read any conversation, including hidden bodies. Each admin/conversation view is audited at most once an hour.
// before: {messages, hasMore, hasNewer:false}; around: {messages, hasMore, hasNewer} centred on the id;
// after: {messages, hasNewer} (the newer page).
r.get('/conversations/:id/messages', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const convId = idParam(c, 'id');
  if (!(await first(db, 'SELECT id FROM conversations WHERE id = ?', convId))) throw new HttpError(404, 'Conversation not found');
  const { before, after, around, limit } = query(c, messagesQuery);

  const key = `${user.id}:${convId}`;
  const ts = now();
  if (ts - (viewLog.get(key) ?? 0) > VIEW_AUDIT_MS) {
    await audit(c.env, user.id, 'view_conversation', 'conversation', convId, {});
    viewLog.set(key, ts);
  }
  const ser = async (rows: any[]) => serializeMessages(c.env, rows, user, await online(c));

  if (after) {
    const rows = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?', convId, after, limit + 1);
    return c.json({ messages: await ser(rows.slice(0, limit)), hasNewer: rows.length > limit });
  }
  if (around) {
    const half = Math.floor(limit / 2);
    const older = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, around, half + 1);
    const newer = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id >= ? ORDER BY id ASC LIMIT ?', convId, around, limit - half + 1);
    const page = [...older.slice(0, half).reverse(), ...newer.slice(0, limit - half)];
    return c.json({
      messages: await ser(page),
      hasMore: older.length > half,
      hasNewer: newer.length > limit - half,
    });
  }
  const rows = before
    ? await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, before, limit + 1)
    : await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', convId, limit + 1);
  const hasMore = rows.length > limit;
  return c.json({ messages: await ser(rows.slice(0, limit).reverse()), hasMore, hasNewer: false });
});

// ---------- messages ----------

// DELETE /messages/:id (soft delete)
r.delete('/messages/:id', async (c) => {
  const env = c.env;
  const db = env.DB;
  const mid = idParam(c, 'id');
  const row = await msgRow(db, mid);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at == null) {
    await batch(db, [
      stmt(db, `UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL
        WHERE id = ?`, now(), mid),
      stmt(db, 'DELETE FROM reactions WHERE message_id = ?', mid),
      auditStmt(env, c.get('user').id, 'message.delete', 'message', mid, { conversationId: row.conversation_id, authorId: row.user_id }),
    ]);
    await broadcastMessage(env, await online(c), row.conversation_id, mid);
  }
  return c.body(null, 204);
});

// POST /messages/:id/hide {hidden}
r.post('/messages/:id/hide', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, z.strictObject({ hidden: z.boolean() }));
  const mid = idParam(c, 'id');
  const row = await msgRow(db, mid);
  if (!row) throw new HttpError(404, 'Message not found');
  const user = c.get('user');
  const hidden = b.hidden;
  await batch(db, [
    stmt(db, 'UPDATE messages SET hidden_at = ? WHERE id = ?', hidden ? (row.hidden_at ?? now()) : null, mid),
    auditStmt(env, user.id, hidden ? 'message.hide' : 'message.unhide', 'message', mid, { conversationId: row.conversation_id }),
  ]);
  const on = await online(c);
  await broadcastMessage(env, on, row.conversation_id, mid);
  // The admin's response carries the full (admin) view, including the flag id.
  const fresh = await msgRow(db, mid);
  return c.json({ message: fresh ? await serializeMessageRow(env, fresh, user, on) : null });
});

// ---------- moderation flags ----------

// GET /flags?status=&page=&source=&severity=&category=
// Filters are applied in SQL so `total` counts the filtered set. `category` matches inside the JSON categories array.
r.get('/flags', async (c) => {
  const db = c.env.DB;
  const { status, page, source, severity, category } = query(c, flagsQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  if (status !== 'all') { where.push('f.status = ?'); params.push(status); }
  if (source) { where.push('f.source = ?'); params.push(source); }
  if (severity) { where.push('f.severity = ?'); params.push(severity); }
  if (category) { where.push('EXISTS (SELECT 1 FROM json_each(f.categories) AS j WHERE j.value = ?)'); params.push(category); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM moderation_flags f ${whereSql}`, ...params),
    all<any>(db, `${flagSelect} ${whereSql} ORDER BY f.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(page)),
  ]);
  return c.json({ flags: await serializeFlags(c.env, rows), total: Number(tot?.n ?? 0) });
});

// GET /moderation/stats?days=30
r.get('/moderation/stats', async (c) => {
  const { days } = query(c, z.object({ days: daysField(30, 365) }));
  return c.json(await moderationStats(c.env, days));
});

// POST /flags/:id/review {action: 'uphold'|'dismiss'|'reopen'} -> Flag
r.post('/flags/:id/review', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, reviewSchema);
  const id = idParam(c, 'id');
  const row = await first<any>(db, 'SELECT * FROM moderation_flags WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Flag not found');
  const user = c.get('user');
  const t = now();
  const writes: D1PreparedStatement[] = [];
  if (b.action === 'uphold') {
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'upheld', reviewed_by = ?, reviewed_at = ? WHERE id = ?", user.id, t, id));
    if (row.message_id != null) {
      writes.push(stmt(db, "UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?", t, row.message_id));
    }
  } else if (b.action === 'dismiss') {
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE id = ?", user.id, t, id));
    if (row.message_id != null) {
      writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id = ? AND ${NO_BLOCKING}`, row.message_id));
    }
  } else {
    // reopen: back to open. An AI/admin flag hides its message again (as when it was first raised, when hide_flagged
    // is on); otherwise the message un-hides unless another flag still holds it.
    const hides = row.source !== 'report' && row.severity !== 'low' && !!(await getSetting(env, 'hide_flagged'));
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'open', reviewed_by = NULL, reviewed_at = NULL WHERE id = ?", id));
    if (row.message_id != null) {
      if (hides) writes.push(stmt(db, "UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?", t, row.message_id));
      else writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id = ? AND ${NO_BLOCKING}`, row.message_id));
    }
  }
  writes.push(auditStmt(env, user.id, `flag.${b.action}`, 'flag', id, { messageId: row.message_id, userId: row.user_id, severity: row.severity }));
  await batch(db, writes);
  await recomputeStrikes(env, row.user_id);

  const on = await online(c);
  if (row.message_id != null) {
    const msg = await msgRow(db, row.message_id);
    if (msg) await emitToConversation(env, msg.conversation_id, 'message:updated', await serializeMessageRow(env, msg, null, on));
  }
  const author = await userRow(db, row.user_id);
  if (author) await emitToUser(env, author.id, 'account:updated', toMe(author, on));

  const flagRow = await first<any>(db, `${flagSelect} WHERE f.id = ?`, id);
  return c.json(flagRow ? (await serializeFlags(env, [flagRow]))[0] : null);
});

// POST /flags/bulk-review {ids (<=100), action: 'uphold'|'dismiss'} -> {flags}
// One batch: a set-based flag update, the matching message update, one strike recount for all affected users and
// one audit INSERT ... SELECT. Realtime message/account updates go out after the response.
r.post('/flags/bulk-review', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, bulkReviewSchema);
  const admin = c.get('user');
  const ids = [...new Set(b.ids)];
  const found = await all<any>(db, 'SELECT * FROM moderation_flags WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  if (!found.length) return c.json({ flags: [] });
  const flagJson = JSON.stringify(found.map((f) => f.id));
  const msgIds = [...new Set(found.map((f) => f.message_id).filter((x): x is number => x != null))];
  const userIds = [...new Set(found.map((f) => f.user_id))];
  const userJson = JSON.stringify(userIds);
  const t = now();
  const FLAGS = '(SELECT value FROM json_each(?))';
  const MSG_OF_FLAGS = `(SELECT message_id FROM moderation_flags WHERE id IN ${FLAGS} AND message_id IS NOT NULL)`;
  const uphold = b.action === 'uphold';

  const writes: D1PreparedStatement[] = [
    stmt(db, `UPDATE moderation_flags SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id IN ${FLAGS}`,
      uphold ? 'upheld' : 'dismissed', admin.id, t, flagJson),
    uphold
      ? stmt(db, `UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id IN ${MSG_OF_FLAGS}`, t, flagJson)
      : stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id IN ${MSG_OF_FLAGS} AND ${NO_BLOCKING}`, flagJson),
    strikesStmt(db, userJson),
    stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
      SELECT ?, 'flag.' || ?, 'flag', f.id, json_object('messageId', f.message_id, 'userId', f.user_id, 'severity', f.severity, 'bulk', json('true')), ?
      FROM moderation_flags f WHERE f.id IN ${FLAGS}`, admin.id, b.action, t, flagJson),
  ];
  await batch(db, writes);

  const authors = await all<any>(db, 'SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))', userJson);
  const on = await online(c);
  const perUser: Record<number, unknown> = {};
  for (const u of authors) perUser[u.id] = toMe(u, on);
  later(c, (async () => {
    await emitMessages(env, msgIds);
    await emitToUsers(env, authors.map((u) => u.id), 'account:updated', null, perUser);
  })());

  const flagRows = await all<any>(db, `${flagSelect} WHERE f.id IN ${FLAGS} ORDER BY f.id DESC`, flagJson);
  return c.json({ flags: await serializeFlags(env, flagRows) });
});

// ---------- settings ----------

// GET /settings
r.get('/settings', async (c) => c.json(await getPublicSettings(c.env)));

// PATCH /settings. The API keys are write-only: they are never returned or audited (the audit lists key names only).
// registration_mode and registration_open are kept in sync (open <=> true); when both are sent, registration_mode wins.
r.patch('/settings', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, settingsSchema);
  const keys = Object.keys(b) as (keyof typeof b)[];
  const user = c.get('user');
  const previousAnnouncement = keys.includes('announcement') ? await getSetting(env, 'announcement') : undefined;

  // Audit values: non-secret, non-announcement settings only (the blocklist is audited by size).
  const values: Record<string, unknown> = {};
  for (const k of keys) if (!SECRET_SETTINGS.has(k) && k !== 'announcement' && k !== 'blocklist') values[k] = b[k];
  if (b.blocklist) values.blocklistEntries = b.blocklist.length;

  const toWrite = new Map<string, unknown>();
  for (const k of keys) toWrite.set(k, b[k]);
  if (b.registration_mode !== undefined) toWrite.set('registration_open', b.registration_mode === 'open');
  else if (b.registration_open !== undefined) toWrite.set('registration_mode', b.registration_open ? 'open' : 'closed');

  const writes: D1PreparedStatement[] = [];
  if (toWrite.size) {
    // One multi-row upsert (same effect as setSetting per key).
    const entries = [...toWrite];
    const placeholders = entries.map(() => '(?, ?)').join(', ');
    writes.push(stmt(db, `INSERT INTO settings(key, value) VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ...entries.flatMap(([k, v]) => [k, JSON.stringify(v)])));
  }
  writes.push(auditStmt(env, user.id, 'settings.update', 'settings', null, {
    changed: keys,
    ...(Object.keys(values).length ? { values } : {}),
  }));
  await batch(db, writes);

  const s = await getAllSettings(env);
  // The announcement is pushed live only while its scheduled window is open; /api/meta serves it inside the window.
  if (keys.includes('announcement') && b.announcement !== previousAnnouncement && announcementWindowOpen(s)) {
    try { await hub(env).broadcast('announcement', { text: b.announcement }); } catch (err) { console.warn('[admin] announcement broadcast failed', (err as Error)?.message); }
  }
  return c.json(await getPublicSettings(env, s));
});

// POST /settings/test -> { ok, provider, model, error?, latencyMs }
r.post('/settings/test', async (c) => {
  const b: any = await body(c, z.any());
  const provider = (PROVIDERS as readonly string[]).includes(b?.provider) ? b.provider : undefined;
  return c.json(await testConnection(c.env, provider));
});

// GET /moderation/status -> provider quotas/cooldowns + backlog of messages waiting to be scanned
r.get('/moderation/status', async (c) => c.json(await moderationStatus(c.env)));

// ---------- announcements ----------

// POST /broadcast {text} - sets the announcement banner and pushes it to everyone.
r.post('/broadcast', async (c) => {
  const env = c.env;
  const b = await body(c, broadcastSchema);
  await batch(env.DB, [
    stmt(env.DB, "INSERT INTO settings(key, value) VALUES ('announcement', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(b.text)),
    auditStmt(env, c.get('user').id, 'broadcast', 'settings', null, { text: b.text }),
  ]);
  try { await hub(env).broadcast('announcement', { text: b.text }); } catch (err) { console.warn('[admin] broadcast failed', (err as Error)?.message); }
  return c.json({ announcement: b.text });
});

// ---------- audit ----------

/** Resolves target labels for a page of audit rows: one query per target type present (users, conversations). */
async function targetLabeler(db: D1Database, rows: any[]) {
  const idsOf = (type: string) => [...new Set(rows.filter((x) => x.target_type === type && x.target_id != null).map((x) => x.target_id as number))];
  const uIds = idsOf('user');
  const cIds = idsOf('conversation');
  const [users, convs] = await Promise.all([
    uIds.length ? all<any>(db, 'SELECT id, username, display_name FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(uIds)) : Promise.resolve([]),
    cIds.length ? all<any>(db, 'SELECT id, name, type FROM conversations WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(cIds)) : Promise.resolve([]),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const convMap = new Map(convs.map((cv) => [cv.id, cv]));
  return (row: any): string | null => {
    const type: string | null = row.target_type ?? null;
    const id: number | null = row.target_id ?? null;
    const details = parseJson(row.details, {}) as Record<string, any>;
    if (!type) return null;
    switch (type) {
      case 'user': {
        const u = id != null ? userMap.get(id) : undefined;
        if (u) return `${u.display_name} (@${u.username})`;
        return details.username ? `${details.username} (deleted)` : `User #${id}`;
      }
      case 'conversation': {
        const cv = id != null ? convMap.get(id) : undefined;
        if (cv) return cv.name || (cv.type === 'dm' ? `Direct message #${id}` : `Group #${id}`);
        return `Conversation #${id}`;
      }
      case 'message': return `Message #${id}`;
      case 'flag': return `Flag #${id}`;
      case 'invite': return details.code ? `Invite ${details.code}` : 'Invite';
      case 'settings': return 'Settings';
      default: return id != null ? `${type} #${id}` : type;
    }
  };
}

// GET /audit?page=&action=&adminId=&from=&to=&format=json|csv
r.get('/audit', async (c) => {
  const db = c.env.DB;
  const q = query(c, auditQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.action) { where.push('a.action = ?'); params.push(q.action); }
  if (q.adminId) { where.push('a.admin_id = ?'); params.push(q.adminId); }
  if (q.from != null) { where.push('a.created_at >= ?'); params.push(q.from); }
  if (q.to != null) { where.push('a.created_at <= ?'); params.push(q.to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const select = `SELECT a.*, u.display_name AS admin_name FROM audit_log a LEFT JOIN users u ON u.id = a.admin_id`;

  if (q.format === 'csv') {
    const rows = await all<any>(db, `${select} ${whereSql} ORDER BY a.id DESC LIMIT ?`, ...params, CSV_MAX);
    const label = await targetLabeler(db, rows);
    const text = csvText(['id', 'createdAt', 'adminId', 'adminName', 'action', 'targetType', 'targetId', 'targetLabel', 'details'],
      rows.map((x) => [
        x.id, iso(x.created_at), x.admin_id ?? '', x.admin_name ?? '', x.action, x.target_type ?? '', x.target_id ?? '',
        label(x) ?? '', x.details,
      ]));
    return csvDownload(c, text, `audit-${today()}.csv`);
  }

  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM audit_log a ${whereSql}`, ...params),
    all<any>(db, `${select} ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(q.page)),
  ]);
  const label = await targetLabeler(db, rows);
  return c.json({
    entries: rows.map((x) => ({
      id: x.id,
      admin: x.admin_id != null ? { id: x.admin_id, displayName: x.admin_name ?? '' } : null,
      action: x.action,
      target: x.target_type ? { type: x.target_type, id: x.target_id ?? null, label: label(x) } : null,
      targetType: x.target_type ?? null,
      targetId: x.target_id ?? null,
      details: parseJson(x.details, {}),
      createdAt: x.created_at,
    })),
    total: Number(tot?.n ?? 0),
  });
});

export default r;
