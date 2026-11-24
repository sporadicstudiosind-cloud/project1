import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env, UserRow } from '../env';
import { all, batch, first, inList, now, stmt } from '../db';
import { body, query, idParam, HttpError, later, requireAdmin, requireAuth, online } from '../http';
import { hub, disconnectUser, emitToConversation, emitToUser, emitToUsers, conversationMemberIds } from '../hub';
import { hashPassword } from '../security';
import { recomputeStrikes, serializeFlags, moderationStatus, testConnection } from '../moderation';
import { toPublicUser, toMe, serializeMessages, serializeMessageRow, perMemberConversations } from '../serialize';
import { getSetting, getPublicSettings, audit } from '../settings';

// Port of server/src/routes/admin.js. Mounted at /api/admin by index.ts; every route requires an authenticated admin.
// Differences from Node: D1 has no interactive transactions, so each `tx(() => ...)` becomes one D1 `batch` (atomic),
// with reads done first. Statements that depend on a read are issued after it. Presence comes from the hub snapshot.

const r = new Hono<AppEnv>();
r.use('*', requireAuth, requireAdmin);

const PAGE_SIZE = 50;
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

function parseJson(text: string, fallback: unknown) {
  try { return JSON.parse(text); } catch { return fallback; }
}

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

// ---------- schemas ----------

const pageField = z.coerce.number().int().min(1).default(1);
const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'banned', 'suspended', 'flagged', 'admins']).default('all'),
  page: pageField,
});
const flagsQuery = z.object({
  status: z.enum(['open', 'upheld', 'dismissed', 'all']).default('open'),
  page: pageField,
});
const conversationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: pageField,
});
const messagesQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const auditQuery = z.object({ page: pageField });

const patchUserSchema = z.strictObject({
  role: z.enum(['user', 'admin']).optional(),
  banned: z.boolean().optional(),
  banReason: z.string().trim().max(500).nullable().optional(),
  suspendedUntil: z.number().int().positive().nullable().optional(),
  resetStrikes: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
});
const resetPasswordSchema = z.strictObject({ newPassword: z.string().min(8).max(128) });
const reviewSchema = z.strictObject({ action: z.enum(['uphold', 'dismiss']) });
const hideSchema = z.strictObject({ hidden: z.boolean() });
const broadcastSchema = z.strictObject({ text: z.string().trim().min(1).max(500) });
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
  registration_open: z.boolean().optional(),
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
});

// ---------- stats ----------

// GET /stats. "Today" is UTC midnight (Workers have no local timezone).
r.get('/stats', async (c) => {
  const db = c.env.DB;
  const t0 = new Date();
  t0.setUTCHours(0, 0, 0, 0);
  const startOfToday = t0.getTime();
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

// ---------- users ----------

// GET /users?q=&filter=&page=
r.get('/users', async (c) => {
  const db = c.env.DB;
  const { q, filter, page } = query(c, usersQuery);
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

  const [tot, rows, on] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM users u ${whereSql}`, ...params),
    all<any>(db, `SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
      FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(page)),
    online(c),
  ]);
  return c.json({ users: rows.map((u) => adminUser(u, on)), total: Number(tot?.n ?? 0) });
});

// GET /users/:id
r.get('/users/:id', async (c) => {
  const db = c.env.DB;
  const uid = idParam(c, 'id');
  const [row, on] = await Promise.all([userWithCount(db, uid), online(c)]);
  if (!row) throw new HttpError(404, 'User not found');
  const [flagRows, convRows] = await Promise.all([
    all<any>(db, `${flagSelect} WHERE f.user_id = ? ORDER BY f.id DESC LIMIT 100`, uid),
    all<any>(db, `SELECT c.id, c.type, c.name,
        (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) AS member_count
      FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ? ORDER BY c.updated_at DESC`, uid),
  ]);
  return c.json({
    user: adminUser(row, on),
    flags: await serializeFlags(c.env, flagRows),
    conversations: convRows.map((cv) => ({ id: cv.id, type: cv.type, name: cv.name, memberCount: cv.member_count })),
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

// GET /conversations/:id/messages?before=&limit=
// Admins read any conversation, including hidden bodies. Each admin/conversation view is audited at most once an hour.
r.get('/conversations/:id/messages', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const convId = idParam(c, 'id');
  if (!(await first(db, 'SELECT id FROM conversations WHERE id = ?', convId))) throw new HttpError(404, 'Conversation not found');
  const { before, limit } = query(c, messagesQuery);

  const key = `${user.id}:${convId}`;
  const ts = now();
  if (ts - (viewLog.get(key) ?? 0) > VIEW_AUDIT_MS) {
    await audit(c.env, user.id, 'view_conversation', 'conversation', convId, {});
    viewLog.set(key, ts);
  }

  const rows = before
    ? await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, before, limit + 1)
    : await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', convId, limit + 1);
  const hasMore = rows.length > limit;
  const messages = await serializeMessages(c.env, rows.slice(0, limit).reverse(), user, await online(c));
  return c.json({ messages, hasMore });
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
  const b = await body(c, hideSchema);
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

// GET /flags?status=&page=
r.get('/flags', async (c) => {
  const db = c.env.DB;
  const { status, page } = query(c, flagsQuery);
  const whereSql = status === 'all' ? '' : 'WHERE f.status = ?';
  const params: unknown[] = status === 'all' ? [] : [status];
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM moderation_flags f ${whereSql}`, ...params),
    all<any>(db, `${flagSelect} ${whereSql} ORDER BY f.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(page)),
  ]);
  return c.json({ flags: await serializeFlags(c.env, rows), total: Number(tot?.n ?? 0) });
});

// POST /flags/:id/review {action: 'uphold'|'dismiss'} -> Flag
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
  } else {
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE id = ?", user.id, t, id));
    if (row.message_id != null) {
      writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id = ? AND ${NO_BLOCKING}`, row.message_id));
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

// ---------- settings ----------

// GET /settings
r.get('/settings', async (c) => c.json(await getPublicSettings(c.env)));

// PATCH /settings. The API keys are write-only: they are never returned or audited (the audit lists key names only).
r.patch('/settings', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, settingsSchema);
  const keys = Object.keys(b) as (keyof typeof b)[];
  const user = c.get('user');
  const previousAnnouncement = keys.includes('announcement') ? await getSetting(env, 'announcement') : undefined;

  // Audit values: non-secret, non-announcement settings only.
  const values: Record<string, unknown> = {};
  for (const k of keys) if (!SECRET_SETTINGS.has(k) && k !== 'announcement') values[k] = b[k];

  const writes: D1PreparedStatement[] = [];
  if (keys.length) {
    // One multi-row upsert (same effect as setSetting per key).
    const placeholders = keys.map(() => '(?, ?)').join(', ');
    writes.push(stmt(db, `INSERT INTO settings(key, value) VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ...keys.flatMap((k) => [k, JSON.stringify(b[k])])));
  }
  writes.push(auditStmt(env, user.id, 'settings.update', 'settings', null, {
    changed: keys,
    ...(Object.keys(values).length ? { values } : {}),
  }));
  await batch(db, writes);

  if (keys.includes('announcement') && b.announcement !== previousAnnouncement) {
    try { await hub(env).broadcast('announcement', { text: b.announcement }); } catch (err) { console.warn('[admin] announcement broadcast failed', (err as Error)?.message); }
  }
  return c.json(await getPublicSettings(env));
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

// GET /audit?page=
r.get('/audit', async (c) => {
  const db = c.env.DB;
  const { page } = query(c, auditQuery);
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM audit_log'),
    all<any>(db, `SELECT a.*, u.display_name AS admin_name FROM audit_log a
      LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.id DESC LIMIT ? OFFSET ?`, PAGE_SIZE, offsetOf(page)),
  ]);
  return c.json({
    entries: rows.map((x) => ({
      id: x.id,
      admin: x.admin_id != null ? { id: x.admin_id, displayName: x.admin_name ?? '' } : null,
      action: x.action,
      targetType: x.target_type ?? null,
      targetId: x.target_id ?? null,
      details: parseJson(x.details, {}),
      createdAt: x.created_at,
    })),
    total: Number(tot?.n ?? 0),
  });
});

export default r;
