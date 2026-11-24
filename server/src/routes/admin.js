import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import { requireAuth, requireAdmin, validate, HttpError } from '../middleware.js';
import { hashPassword } from '../security.js';
import { recomputeStrikes, serializeFlag } from '../moderation.js';
import { toPublicUser, toMe, serializeConversation, serializeMessage, serializeMessageRow } from '../serialize.js';
import { getSetting, setSetting, getPublicSettings, audit } from '../settings.js';
import { emitToUser, emitToConversation, isOnline } from '../socket.js';

// Mounted at /api/admin by app.js. Every route requires an authenticated admin.
const router = Router();
router.use(requireAuth, requireAdmin);

const PAGE_SIZE = 50;
// Lazy so moderation.js can be added/changed independently; handlers degrade if it is absent.
const mod = () => import('../moderation.js');
// Throttle for the view_conversation audit: one entry per admin per conversation per hour.
const VIEW_AUDIT_MS = 60 * 60 * 1000;
const viewLog = new Map();
const SECRET_SETTINGS = new Set(['openrouter_api_key', 'gemini_api_key']);

// ---------- helpers ----------

const ioOf = (req) => req.app.get('io');

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

function parseQuery(schema, query) {
  const r = schema.safeParse(query ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'query'}: ${i.message}`);
  }
  return r.data;
}

const pageField = z.coerce.number().int().min(1).default(1);
const offsetOf = (page) => (page - 1) * PAGE_SIZE;
// Escape LIKE wildcards so user input is matched literally.
const likeTerm = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const LIKE_ESCAPE = "ESCAPE '\\'";

function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

const count = (sql, ...params) => db.prepare(sql).get(...params).n;
const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const msgRow = (id) => db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
const userWithCount = (id) => db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
  FROM users u WHERE u.id = ?`).get(id);

/** AdminUser: the public user plus moderation/account fields. */
function adminUser(u) {
  return {
    ...toPublicUser(u),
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

const flagSelect = `SELECT f.*, m.hidden_at AS msg_hidden_at
  FROM moderation_flags f LEFT JOIN messages m ON m.id = f.message_id`;


// A flag still keeps a message hidden if it is an open/upheld AI or admin flag, or an upheld user report.
const BLOCKING_FLAG_SQL = `((source IN ('ai','admin') AND status IN ('open','upheld')) OR (source = 'report' AND status = 'upheld'))`;

/** Un-hides a message once no other blocking flag remains on it. */
function unhideIfClear(messageId, exceptFlagId) {
  if (!msgRow(messageId)) return;
  const blocking = db.prepare(`SELECT 1 FROM moderation_flags WHERE message_id = ? AND id != ? AND ${BLOCKING_FLAG_SQL}`)
    .get(messageId, exceptFlagId);
  if (blocking) return;
  db.prepare(`UPDATE messages SET hidden_at = NULL,
    moderation_status = CASE WHEN moderation_status = 'flagged' THEN 'clean' ELSE moderation_status END
    WHERE id = ?`).run(messageId);
}

function upholdFlag(row, adminId) {
  db.prepare("UPDATE moderation_flags SET status = 'upheld', reviewed_by = ?, reviewed_at = ? WHERE id = ?")
    .run(adminId, now(), row.id);
  if (row.message_id && msgRow(row.message_id)) {
    db.prepare("UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?")
      .run(now(), row.message_id);
  }
  recomputeStrikes(row.user_id);
}

function dismissFlag(row, adminId) {
  db.prepare("UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE id = ?")
    .run(adminId, now(), row.id);
  if (row.message_id) unhideIfClear(row.message_id, row.id);
  recomputeStrikes(row.user_id);
}

/** Sends the updated (non-admin view) message to its conversation room. */
function broadcastMessage(io, conversationId, messageId) {
  if (io) emitToConversation(io, conversationId, 'message:updated', serializeMessage(messageId, null));
}

function emitAccount(io, userId) {
  const u = userRow(userId);
  if (u) emitToUser(io, userId, 'account:updated', toMe(u));
}

const countActiveAdmins = (exceptId) => count(
  "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND banned_at IS NULL AND id != ?", exceptId,
);

/** Soft-deletes a message and its reactions (same effect as the author/moderator delete in messages.js). */
function softDeleteMessage(mid) {
  db.prepare(`UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL
    WHERE id = ?`).run(now(), mid);
  db.prepare('DELETE FROM reactions WHERE message_id = ?').run(mid);
}

/** Account-deletion cleanup, mirrored from routes/auth.js DELETE /account. Returns the user's former conversations. */
function deleteUserCascade(uid) {
  return tx(() => {
    const memberOf = db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?').all(uid)
      .map((r) => r.conversation_id);
    const ownedIds = db.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ? AND role = 'owner'")
      .all(uid).map((r) => r.conversation_id);

    // Cascades remove membership, messages, reactions for this user.
    db.prepare('DELETE FROM users WHERE id = ?').run(uid);

    // If the deleted user owned a group with members left and no other owner, promote the oldest member.
    const promote = db.prepare(`UPDATE conversation_members SET role = 'owner'
      WHERE conversation_id = ? AND user_id = (
        SELECT user_id FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id LIMIT 1
      ) AND NOT EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = ? AND role = 'owner')`);
    for (const cid of ownedIds) promote.run(cid, cid, cid);

    // Drop conversations that have no members left.
    const remaining = db.prepare('SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ?');
    const delConv = db.prepare('DELETE FROM conversations WHERE id = ?');
    for (const cid of memberOf) if (remaining.get(cid).n === 0) delConv.run(cid);
    return memberOf;
  });
}

// ---------- schemas ----------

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
  moderation_provider: z.enum(['openrouter', 'gemini']).optional(),
  moderation_fallback: z.boolean().optional(),
  gemini_api_key: z.string().trim().max(200).optional(), // write-only
  gemini_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  openrouter_daily_limit: z.number().int().min(0).max(1000000).optional(),
  gemini_daily_limit: z.number().int().min(0).max(1000000).optional(),
  openrouter_zero_retention: z.boolean().optional(),
  moderation_batch_size: z.number().int().min(1).max(25).optional(),
  moderation_batch_wait_seconds: z.number().int().min(0).max(300).optional(),
});

// ---------- stats ----------

// GET /stats
router.get('/stats', (_req, res) => {
  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  const startOfToday = t0.getTime();
  const onlineUsers = db.prepare('SELECT id FROM users').all().filter((u) => isOnline(u.id)).length;
  res.json({
    users: count('SELECT COUNT(*) AS n FROM users'),
    bannedUsers: count('SELECT COUNT(*) AS n FROM users WHERE banned_at IS NOT NULL'),
    suspendedUsers: count('SELECT COUNT(*) AS n FROM users WHERE suspended_until > ?', now()),
    conversations: count('SELECT COUNT(*) AS n FROM conversations'),
    messages: count('SELECT COUNT(*) AS n FROM messages'),
    messagesToday: count('SELECT COUNT(*) AS n FROM messages WHERE created_at >= ?', startOfToday),
    openFlags: count("SELECT COUNT(*) AS n FROM moderation_flags WHERE status = 'open'"),
    flagsToday: count('SELECT COUNT(*) AS n FROM moderation_flags WHERE created_at >= ?', startOfToday),
    onlineUsers,
  });
});

// ---------- users ----------

// GET /users?q=&filter=&page=
router.get('/users', (req, res) => {
  const { q, filter, page } = parseQuery(usersQuery, req.query);
  const where = [];
  const params = [];
  if (q) {
    where.push(`(u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})`);
    params.push(likeTerm(q), likeTerm(q));
  }
  if (filter === 'banned') where.push('u.banned_at IS NOT NULL');
  if (filter === 'suspended') { where.push('u.suspended_until > ?'); params.push(now()); }
  if (filter === 'flagged') where.push("EXISTS (SELECT 1 FROM moderation_flags f WHERE f.user_id = u.id AND f.status != 'dismissed')");
  if (filter === 'admins') where.push("u.role = 'admin'");
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = count(`SELECT COUNT(*) AS n FROM users u ${whereSql}`, ...params);
  const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
    FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`).all(...params, PAGE_SIZE, offsetOf(page));
  res.json({ users: rows.map(adminUser), total });
});

// GET /users/:id
router.get('/users/:id', (req, res) => {
  const uid = parseId(req.params.id);
  const row = userWithCount(uid);
  if (!row) throw new HttpError(404, 'User not found');
  const flags = db.prepare(`${flagSelect} WHERE f.user_id = ? ORDER BY f.id DESC LIMIT 100`).all(uid).map((r) => serializeFlag(r.id));
  const conversations = db.prepare(`SELECT c.id, c.type, c.name,
      (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) AS member_count
    FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
    WHERE cm.user_id = ? ORDER BY c.updated_at DESC`).all(uid)
    .map((c) => ({ id: c.id, type: c.type, name: c.name, memberCount: c.member_count }));
  res.json({ user: adminUser(row), flags, conversations });
});

// PATCH /users/:id
// resetStrikes: strikes become 0 and every non-dismissed flag of the user is marked dismissed
// (reviewedBy = acting admin); messages hidden only by those flags are un-hidden.
router.patch('/users/:id', validate(patchUserSchema), (req, res) => {
  const uid = parseId(req.params.id);
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  const b = req.body;
  const adminId = req.user.id;
  const self = uid === adminId;
  const roleChange = b.role !== undefined && b.role !== target.role;
  const wasBanned = target.banned_at != null;
  const willBan = b.banned === true && !wasBanned;
  const willUnban = b.banned === false && wasBanned;

  if (self && roleChange) throw new HttpError(400, 'You cannot change your own role');
  if (self && b.banned === true) throw new HttpError(400, 'You cannot ban yourself');
  // Defensive: the acting admin is always an active admin and self-changes are refused above,
  // so this only fires if that invariant is ever broken.
  const losesActiveAdmin = target.role === 'admin' && !wasBanned && (willBan || (roleChange && b.role !== 'admin'));
  if (losesActiveAdmin && countActiveAdmins(uid) === 0) throw new HttpError(400, 'Cannot remove the last active admin');

  tx(() => {
    if (roleChange) {
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role, uid);
      audit(adminId, 'user.role', 'user', uid, { from: target.role, to: b.role });
    }
    if (willBan) {
      db.prepare('UPDATE users SET banned_at = ?, ban_reason = ?, token_version = token_version + 1 WHERE id = ?')
        .run(now(), b.banReason ?? '', uid);
      audit(adminId, 'user.ban', 'user', uid, { reason: b.banReason ?? '' });
    } else if (willUnban) {
      db.prepare('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(uid);
      audit(adminId, 'user.unban', 'user', uid, {});
    } else if (wasBanned && b.banReason !== undefined) {
      db.prepare('UPDATE users SET ban_reason = ? WHERE id = ?').run(b.banReason, uid);
    }
    if (b.suspendedUntil !== undefined) {
      db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(b.suspendedUntil, uid);
      audit(adminId, b.suspendedUntil ? 'user.suspend' : 'user.unsuspend', 'user', uid, { until: b.suspendedUntil });
    }
    if (b.resetStrikes) {
      const open = db.prepare("SELECT * FROM moderation_flags WHERE user_id = ? AND status != 'dismissed'").all(uid);
      for (const f of open) dismissFlag(f, adminId);
      db.prepare('UPDATE users SET strikes = 0 WHERE id = ?').run(uid);
      audit(adminId, 'user.reset_strikes', 'user', uid, { dismissed: open.length });
    }
    if (b.displayName !== undefined) {
      db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(b.displayName, uid);
      audit(adminId, 'user.rename', 'user', uid, { displayName: b.displayName });
    }
  });

  const io = ioOf(req);
  if (willBan && io) io.in('user:' + uid).disconnectSockets(true);
  emitAccount(io, uid);
  res.json(adminUser(userWithCount(uid)));
});

// DELETE /users/:id
router.delete('/users/:id', (req, res) => {
  const uid = parseId(req.params.id);
  if (uid === req.user.id) throw new HttpError(400, 'You cannot delete your own account here');
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  const isActiveAdmin = target.role === 'admin' && target.banned_at == null;
  if (isActiveAdmin && countActiveAdmins(uid) === 0) throw new HttpError(400, 'Cannot remove the last active admin');

  const memberOf = deleteUserCascade(uid);
  audit(req.user.id, 'user.delete', 'user', uid, { username: target.username });

  const io = ioOf(req);
  if (io) {
    io.in('user:' + uid).disconnectSockets(true);
    for (const cid of memberOf) {
      const others = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(cid);
      for (const o of others) emitToUser(io, o.user_id, 'conversation:updated', serializeConversation(cid, o.user_id));
    }
  }
  res.status(204).end();
});

// POST /users/:id/reset-password
router.post('/users/:id/reset-password', validate(resetPasswordSchema), async (req, res) => {
  const uid = parseId(req.params.id);
  if (!userRow(uid)) throw new HttpError(404, 'User not found');
  const hash = await hashPassword(req.body.newPassword);
  tx(() => {
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(hash, uid);
    audit(req.user.id, 'user.reset_password', 'user', uid, {});
  });
  ioOf(req)?.in('user:' + uid).disconnectSockets(true);
  res.status(204).end();
});

// ---------- conversations ----------

// GET /conversations?q=&page=
router.get('/conversations', (req, res) => {
  const { q, page } = parseQuery(conversationsQuery, req.query);
  const where = [];
  const params = [];
  if (q) {
    const like = likeTerm(q);
    where.push(`(c.name LIKE ? ${LIKE_ESCAPE} OR EXISTS (
      SELECT 1 FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = c.id AND (u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})))`);
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = count(`SELECT COUNT(*) AS n FROM conversations c ${whereSql}`, ...params);
  const rows = db.prepare(`SELECT c.id, c.type, c.name, c.created_at, c.updated_at,
      (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS member_count,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
      (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at
    FROM conversations c ${whereSql} ORDER BY c.updated_at DESC, c.id DESC LIMIT ? OFFSET ?`)
    .all(...params, PAGE_SIZE, offsetOf(page));
  const membersOf = db.prepare(`SELECT u.id, u.username, u.display_name FROM conversation_members cm
    JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? ORDER BY cm.joined_at, u.id`);
  res.json({
    conversations: rows.map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      memberCount: c.member_count,
      messageCount: c.message_count,
      lastMessageAt: c.last_message_at ?? null,
      members: membersOf.all(c.id).map((m) => ({ id: m.id, username: m.username, displayName: m.display_name })),
    })),
    total,
  });
});

// GET /conversations/:id/messages?before=&limit=
// Admins read any conversation, including hidden bodies. Each admin/conversation view is audited at most once an hour.
router.get('/conversations/:id/messages', (req, res) => {
  const convId = parseId(req.params.id);
  if (!db.prepare('SELECT id FROM conversations WHERE id = ?').get(convId)) throw new HttpError(404, 'Conversation not found');
  const { before, limit } = parseQuery(messagesQuery, req.query);

  const key = `${req.user.id}:${convId}`;
  const ts = now();
  if (ts - (viewLog.get(key) ?? 0) > VIEW_AUDIT_MS) {
    audit(req.user.id, 'view_conversation', 'conversation', convId, {});
    viewLog.set(key, ts);
  }

  const rows = before
    ? db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(convId, before, limit + 1)
    : db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(convId, limit + 1);
  const hasMore = rows.length > limit;
  const messages = rows.slice(0, limit).reverse().map((r) => serializeMessageRow(r, req.user));
  res.json({ messages, hasMore });
});

// ---------- messages ----------

// DELETE /messages/:id (soft delete)
router.delete('/messages/:id', (req, res) => {
  const mid = parseId(req.params.id);
  const row = msgRow(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at == null) {
    tx(() => {
      softDeleteMessage(mid);
      audit(req.user.id, 'message.delete', 'message', mid, { conversationId: row.conversation_id, authorId: row.user_id });
    });
    broadcastMessage(ioOf(req), row.conversation_id, mid);
  }
  res.status(204).end();
});

// POST /messages/:id/hide {hidden}
router.post('/messages/:id/hide', validate(hideSchema), (req, res) => {
  const mid = parseId(req.params.id);
  const row = msgRow(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  const hidden = req.body.hidden;
  tx(() => {
    db.prepare('UPDATE messages SET hidden_at = ? WHERE id = ?').run(hidden ? (row.hidden_at ?? now()) : null, mid);
    audit(req.user.id, hidden ? 'message.hide' : 'message.unhide', 'message', mid, { conversationId: row.conversation_id });
  });
  broadcastMessage(ioOf(req), row.conversation_id, mid);
  res.json({ message: serializeMessage(mid, req.user) });
});

// ---------- moderation flags ----------

// GET /flags?status=&page=
router.get('/flags', (req, res) => {
  const { status, page } = parseQuery(flagsQuery, req.query);
  const whereSql = status === 'all' ? '' : 'WHERE f.status = ?';
  const params = status === 'all' ? [] : [status];
  const total = count(`SELECT COUNT(*) AS n FROM moderation_flags f ${whereSql}`, ...params);
  const flags = db.prepare(`${flagSelect} ${whereSql} ORDER BY f.id DESC LIMIT ? OFFSET ?`)
    .all(...params, PAGE_SIZE, offsetOf(page)).map((r) => serializeFlag(r.id));
  res.json({ flags, total });
});

// POST /flags/:id/review {action: 'uphold'|'dismiss'} -> Flag
router.post('/flags/:id/review', validate(reviewSchema), (req, res) => {
  const id = parseId(req.params.id);
  const row = db.prepare('SELECT * FROM moderation_flags WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Flag not found');
  const { action } = req.body;
  tx(() => {
    if (action === 'uphold') upholdFlag(row, req.user.id);
    else dismissFlag(row, req.user.id);
    audit(req.user.id, `flag.${action}`, 'flag', id, { messageId: row.message_id, userId: row.user_id, severity: row.severity });
  });
  const io = ioOf(req);
  const msg = row.message_id ? msgRow(row.message_id) : null;
  if (msg) broadcastMessage(io, msg.conversation_id, msg.id);
  emitAccount(io, row.user_id);
  res.json(serializeFlag(id));
});

// ---------- settings ----------

// GET /settings
router.get('/settings', (_req, res) => {
  res.json(getPublicSettings());
});

// PATCH /settings. The API key is write-only: it is never returned or audited.
router.patch('/settings', validate(settingsSchema), (req, res) => {
  const body = req.body;
  const keys = Object.keys(body);
  const previousAnnouncement = getSetting('announcement');
  tx(() => {
    for (const k of keys) setSetting(k, body[k]);
    // Audit lists changed keys; values are included only for non-secret, non-announcement settings.
    const values = {};
    for (const k of keys) if (!SECRET_SETTINGS.has(k) && k !== 'announcement') values[k] = body[k];
    audit(req.user.id, 'settings.update', 'settings', null, {
      changed: keys,
      ...(Object.keys(values).length ? { values } : {}),
    });
  });
  if (keys.includes('announcement') && body.announcement !== previousAnnouncement) {
    ioOf(req)?.emit('announcement', { text: body.announcement });
  }
  res.json(getPublicSettings());
});

// POST /settings/test -> { ok, model, error?, latencyMs }
router.post('/settings/test', async (req, res) => {
  const m = await mod().catch(() => null);
  if (typeof m?.testConnection !== 'function') throw new HttpError(503, 'Moderation is not available');
  const provider = ['openrouter', 'gemini'].includes(req.body?.provider) ? req.body.provider : undefined;
  res.json(await m.testConnection(provider));
});

// GET /moderation/status -> provider quotas/cooldowns + backlog of messages waiting to be scanned
router.get('/moderation/status', async (_req, res) => {
  const m = await mod().catch(() => null);
  if (typeof m?.moderationStatus !== 'function') throw new HttpError(503, 'Moderation is not available');
  res.json(m.moderationStatus());
});

// ---------- announcements ----------

// POST /broadcast {text} - sets the announcement banner and pushes it to everyone.
router.post('/broadcast', validate(broadcastSchema), (req, res) => {
  const text = req.body.text;
  tx(() => {
    setSetting('announcement', text);
    audit(req.user.id, 'broadcast', 'settings', null, { text });
  });
  ioOf(req)?.emit('announcement', { text });
  res.json({ announcement: text });
});

// ---------- audit ----------

// GET /audit?page=
router.get('/audit', (req, res) => {
  const { page } = parseQuery(auditQuery, req.query);
  const total = count('SELECT COUNT(*) AS n FROM audit_log');
  const rows = db.prepare(`SELECT a.*, u.display_name AS admin_name FROM audit_log a
    LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(PAGE_SIZE, offsetOf(page));
  res.json({
    entries: rows.map((r) => ({
      id: r.id,
      admin: r.admin_id != null ? { id: r.admin_id, displayName: r.admin_name ?? '' } : null,
      action: r.action,
      targetType: r.target_type ?? null,
      targetId: r.target_id ?? null,
      details: parseJson(r.details, {}),
      createdAt: r.created_at,
    })),
    total,
  });
});

export default router;
