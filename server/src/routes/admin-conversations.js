import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now, courtHidden, globalLabel, globalMembersNote } from '../db.js';
import { requireAuth, requireStaff, requirePerm, assertPerm, HttpError } from '../middleware.js';
import { can, canActOn, basePermissions } from '../permissions.js';
import { getSetting, audit } from '../settings.js';
import { isNameHeld, serializeConversation, serializeMessageRow } from '../serialize.js';
import { emitToUser } from '../socket.js';
import { GROUP_MAX, systemMessage } from '../groups.js';
import { joinMembers } from './conversations.js';
import { spectateBlock, auditSpectate } from '../spectate.js'; // ---- spectate ----
import { UPLOAD_KEY_RE } from '../media-cleanup.js';

// Admin console → Conversations: the filtered/sorted list and the per-conversation detail view (overview, transcript
// search, members, media, moderation, staff settings). Mounted at /api/admin/conversations by app.js, BEFORE the main
// admin router: paths this router does not define (GET /, GET /:id/messages) fall through to routes/admin.js.
// Mirrored 1:1 in worker/src/routes/admin-conversations.ts.
//
// Permissions (existing keys only):
//   every read            view_conversations (each detail view is audited as view_conversation, see viewGate)
//   remove a member       edit_users + canActOn(actor, member, 'edit_users')
//   rename / slow mode /  manage_settings
//     clear group photo
//   delete conversation   manage_settings + delete_messages from the base role (it deletes everyone's messages, so a
//                         custom-role grant, which only reaches plain users, is not enough; same rule as file deletes)
//   delete a media file   the existing DELETE /api/admin/system/files/:key (view_system + base delete_messages)
//   spectate live         spectate_conversations + the owner's spectating_enabled switch (see spectate.js); audited
//                         as conversation.spectate. Not view_conversations: the two are granted separately.
// Global channels (#general, the suggestion box) can never be deleted, renamed here, or have members removed.
//
// D1 budget (free plan: ~50 queries and ~100 bound params per request, 5M rows read/day): every handler runs a fixed
// handful of aggregate statements, lists use json_each, and per-conversation counts read the partial indexes from
// migration 0024 (hidden / deleted / attachment / system messages) and the conversations.message_count counter.

const router = Router();
const staff = [requireAuth, requireStaff];
const view = [...staff, requirePerm('view_conversations')];

const PAGE = 25;
const MEMBER_PAGE = 50;
const DAY = 86400000;
const VIEW_THROTTLE_MS = 60 * 60 * 1000;
const PREVIEW_MEMBERS = 6;

const ioOf = (req) => req.app.get('io');
const num = (v) => Number(v ?? 0);
const likeTerm = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const LIKE_ESCAPE = "ESCAPE '\\'";
const utcDayStart = (t) => t - (((t % DAY) + DAY) % DAY);
const utcDate = (t) => new Date(t).toISOString().slice(0, 10);
const cap = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}
/** Zod-parses a query object; empty parameters (`?member=`) count as absent. */
function parseQuery(schema, query) {
  const cleaned = Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== ''));
  const r = schema.safeParse(cleaned);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'query'}: ${i.message}`);
  }
  return r.data;
}
function parseBody(schema, body) {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'body'}: ${i.message}`);
  }
  return r.data;
}

/** 'dm' | 'group' | 'general' | 'suggestions' */
const kindOf = (c) => (c.global_kind ? c.global_kind : c.type);
const keyOfUrl = (url) => {
  const key = typeof url === 'string' && url.startsWith('/uploads/') ? url.slice('/uploads/'.length) : null;
  return key && UPLOAD_KEY_RE.test(key) ? key : null;
};
const mediaKind = (url, type) => {
  if (typeof url === 'string' && url.startsWith('https://static.klipy.com/')) return 'gif';
  const t = String(type ?? '');
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  return 'file';
};
const userRef = (id, username, displayName) => (id == null ? null : { id, username: username ?? null, displayName: displayName ?? null });

/** Throws 400 when safety_require_reason is on and the reason is under 3 characters (the admin.js rule for deletes). */
function requireReason(reason) {
  if (!getSetting('safety_require_reason')) return;
  if (String(reason ?? '').trim().length < 3) throw new HttpError(400, 'Please give a reason');
}

/**
 * Loads the conversation for a detail view and records the view. With safety_transcript_reason on, ?reason= (>= 3
 * characters) is required, as for the transcript. One view_conversation audit row per admin, conversation, tab and
 * reason per hour; the check reads the audit log itself, so it holds across processes and isolates.
 */
function viewGate(req, tab) {
  const convId = parseId(req.params.id);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv || courtHidden(conv, req.user.role)) throw new HttpError(404, 'Conversation not found');
  const reason = String(req.query.reason ?? '').trim().slice(0, 500);
  if ((getSetting('safety_transcript_reason') || reason) && reason.length < 3) throw new HttpError(400, 'Please give a reason');
  const details = reason ? { tab, reason } : { tab };
  const seen = db.prepare(`SELECT 1 AS x FROM audit_log WHERE target_type = 'conversation' AND target_id = ? AND created_at > ?
    AND admin_id = ? AND action = 'view_conversation' AND details = ? LIMIT 1`)
    .get(convId, now() - VIEW_THROTTLE_MS, req.user.id, JSON.stringify(details));
  if (!seen) audit(req.user.id, 'view_conversation', 'conversation', convId, details);
  return { conv, convId };
}

/** What the viewer may do here: null = allowed, otherwise the reason it is not (shown on the disabled control). */
function actionsFor(user, conv) {
  const isGroup = conv.type === 'group';
  const global = !!conv.is_global;
  const label = globalLabel(conv);
  const settings = can(user, 'manage_settings') ? null : 'Needs the Manage settings permission';
  const baseDelete = basePermissions(user).includes('delete_messages');
  return {
    rename: settings ?? (!isGroup ? 'Direct messages have no name' : global ? `The name of ${label} cannot be changed` : null),
    slowMode: settings ?? (!isGroup ? 'Only groups can use slow mode' : null),
    clearPhoto: settings ?? (!isGroup ? 'Direct messages have no group photo' : !conv.avatar_url ? 'This group has no photo' : null),
    delete: global ? `${cap(label)} cannot be deleted`
      : settings ?? (baseDelete ? null : 'Needs the Delete messages permission from your role'),
    removeMembers: !can(user, 'edit_users') ? 'Needs the Edit users permission'
      : global ? globalMembersNote(conv) : !isGroup ? 'Members cannot be removed from a direct message' : null,
    hideMessages: can(user, 'hide_messages') ? null : 'Needs the Hide messages permission',
    deleteMessages: can(user, 'delete_messages') ? null : 'Needs the Delete messages permission',
    deleteFiles: !can(user, 'view_system') ? 'Needs the System view permission'
      : baseDelete ? null : 'Needs the Delete messages permission from your role',
    viewAudit: can(user, 'view_audit') ? null : 'Needs the View audit log permission',
  };
}
/** The phrase the delete dialog asks the admin to type. */
const deletePhrase = (conv) => (conv.type === 'group' && conv.name ? conv.name : 'delete');

/** username, @username or #id → {id, username, displayName}, or null when nobody matches. */
function resolveUser(text) {
  const t = text.trim().replace(/^@/, '');
  const row = /^#?\d+$/.test(t)
    ? db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(Number(t.replace('#', '')))
    : db.prepare('SELECT id, username, display_name FROM users WHERE username = ?').get(t);
  return row ? { id: row.id, username: row.username, displayName: row.display_name } : null;
}

// Every message of the conversation counts toward "last activity" (the newest one), read from idx_messages_conv_time.
const LAST_SQL = '(SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1)';
const MEMBERS_SQL = '(SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id)';
const OPEN_FLAGS_SQL = `(SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id AND f.status = 'open')`;
const FLAGS_SQL = '(SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id)';
const SORT_SQL = {
  activity: (d) => `last_at IS NULL, last_at ${d}, c.id ${d}`,
  messages: (d) => `c.message_count ${d}, c.id ${d}`,
  members: (d) => `member_count ${d}, c.id ${d}`,
  flags: (d) => `open_flags ${d}, flags ${d}, c.id ${d}`,
  created: (d) => `c.created_at ${d}, c.id ${d}`,
};

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(['all', 'dm', 'group', 'global']).default('all'),
  flags: z.enum(['any', 'open']).default('any'),
  moderated: z.enum(['any', 'hidden', 'deleted', 'either']).default('any'),
  active: z.enum(['any', '24h', '7d', '30d', 'inactive']).default('any'),
  createdBy: z.string().trim().max(40).optional(),
  member: z.string().trim().max(40).optional(),
  sort: z.enum(['activity', 'messages', 'members', 'flags', 'created']).default('activity'),
  dir: z.enum(['desc', 'asc']).default('desc'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});

// GET /browse?q=&type=&flags=&moderated=&active=&createdBy=&member=&sort=&dir=&page=
router.get('/browse', ...view, (req, res) => {
  const f = parseQuery(listQuery, req.query);
  const where = [];
  const params = [];
  const resolved = { createdBy: null, member: null };
  const unresolved = [];
  for (const key of ['createdBy', 'member']) {
    if (!f[key]) continue;
    resolved[key] = resolveUser(f[key]);
    if (!resolved[key]) unresolved.push(key);
  }
  const empty = { conversations: [], total: 0, page: f.page, pageSize: PAGE, filters: resolved, unresolved };
  if (unresolved.length) return res.json(empty);

  if (f.q) {
    const like = likeTerm(f.q);
    where.push(`(c.name LIKE ? ${LIKE_ESCAPE} OR EXISTS (
      SELECT 1 FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = c.id AND (u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})))`);
    params.push(like, like, like);
  }
  if (f.type === 'dm') where.push(`c.type = 'dm'`);
  else if (f.type === 'group') where.push(`c.type = 'group' AND c.is_global = 0`);
  else if (f.type === 'global') where.push('c.is_global = 1');
  if (courtHidden({ global_kind: 'court' }, req.user.role)) where.push("c.global_kind IS NOT 'court'");
  if (f.flags === 'open') where.push(`c.id IN (SELECT conversation_id FROM moderation_flags WHERE status = 'open' AND conversation_id IS NOT NULL)`);
  const hiddenSql = 'EXISTS (SELECT 1 FROM messages h WHERE h.conversation_id = c.id AND h.hidden_at IS NOT NULL)';
  const deletedSql = 'EXISTS (SELECT 1 FROM messages d WHERE d.conversation_id = c.id AND d.deleted_at IS NOT NULL)';
  if (f.moderated === 'hidden') where.push(hiddenSql);
  else if (f.moderated === 'deleted') where.push(deletedSql);
  else if (f.moderated === 'either') where.push(`(${hiddenSql} OR ${deletedSql})`);
  const t = now();
  const since = { '24h': t - DAY, '7d': t - 7 * DAY, '30d': t - 30 * DAY }[f.active];
  if (since) { where.push(`${LAST_SQL} >= ?`); params.push(since); }
  if (f.active === 'inactive') { where.push(`(${LAST_SQL} IS NULL OR ${LAST_SQL} < ?)`); params.push(t - 30 * DAY); }
  if (resolved.createdBy) { where.push('c.created_by = ?'); params.push(resolved.createdBy.id); }
  if (resolved.member) { where.push('c.id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?)'); params.push(resolved.member.id); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const dir = f.dir === 'asc' ? 'ASC' : 'DESC';

  const total = num(db.prepare(`SELECT COUNT(*) AS n FROM conversations c ${whereSql}`).get(...params).n);
  const rows = db.prepare(`SELECT c.id, c.type, c.name, c.is_global, c.global_kind, c.created_at, c.created_by, c.message_count,
      cu.username AS creator_username, cu.display_name AS creator_name,
      ${MEMBERS_SQL} AS member_count, ${LAST_SQL} AS last_at, ${OPEN_FLAGS_SQL} AS open_flags, ${FLAGS_SQL} AS flags
    FROM conversations c LEFT JOIN users cu ON cu.id = c.created_by ${whereSql}
    ORDER BY ${SORT_SQL[f.sort](dir)} LIMIT ? OFFSET ?`).all(...params, PAGE, (f.page - 1) * PAGE);

  // The first few members of each non-global conversation on the page, in one query (globals hold everyone).
  const ids = rows.filter((r) => !r.is_global).map((r) => r.id);
  const memberRows = ids.length ? db.prepare(`SELECT conversation_id, id, username, display_name FROM (
      SELECT cm.conversation_id, u.id, u.username, u.display_name,
        ROW_NUMBER() OVER (PARTITION BY cm.conversation_id ORDER BY cm.joined_at, u.id) AS rn
      FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id IN (SELECT value FROM json_each(?))) WHERE rn <= ${PREVIEW_MEMBERS}`).all(JSON.stringify(ids)) : [];
  const membersBy = new Map();
  for (const m of memberRows) {
    if (!membersBy.has(m.conversation_id)) membersBy.set(m.conversation_id, []);
    membersBy.get(m.conversation_id).push({ id: m.id, username: m.username, displayName: m.display_name });
  }
  res.json({
    ...empty,
    total,
    canSpectate: spectateBlock(req.user) === null, // ---- spectate ---- the list shows a Spectate action
    conversations: rows.map((r) => ({
      id: r.id,
      type: r.type,
      kind: kindOf(r),
      name: r.name ?? null,
      isGlobal: !!r.is_global,
      createdAt: r.created_at,
      createdBy: userRef(r.created_by, r.creator_username, r.creator_name),
      memberCount: num(r.member_count),
      messageCount: num(r.message_count),
      lastMessageAt: r.last_at ?? null,
      openFlags: num(r.open_flags),
      flags: num(r.flags),
      members: membersBy.get(r.id) ?? [],
    })),
  });
});

// GET /:id/overview?reason= — header, stat tiles, 30-day sparkline, top posters (30 days), settings, allowed actions.
router.get('/:id/overview', ...view, (req, res) => {
  const { conv, convId } = viewGate(req, 'overview');
  const t = now();
  const start30 = utcDayStart(t) - 29 * DAY;
  const info = db.prepare(`SELECT cu.username AS creator_username, cu.display_name AS creator_name,
      (SELECT COUNT(*) FROM conversation_members WHERE conversation_id = ?1) AS members,
      (SELECT COUNT(*) FROM moderation_flags WHERE conversation_id = ?1) AS flags,
      (SELECT COUNT(*) FROM moderation_flags WHERE conversation_id = ?1 AND status = 'open') AS open_flags,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = ?1 AND kind = 'user' AND created_at >= ?2) AS last7,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = ?1 AND kind = 'user' AND created_at >= ?3) AS last30,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = ?1 AND hidden_at IS NOT NULL) AS hidden,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = ?1 AND deleted_at IS NOT NULL) AS deleted,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = ?1 AND attachment_url IS NOT NULL) AS files,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = ?1 AND kind = 'system') AS system,
      (SELECT created_at FROM messages WHERE conversation_id = ?1 ORDER BY created_at LIMIT 1) AS first_at,
      (SELECT created_at FROM messages WHERE conversation_id = ?1 ORDER BY created_at DESC LIMIT 1) AS last_at
    FROM (SELECT 1) LEFT JOIN users cu ON cu.id = ?4`).get(convId, t - 7 * DAY, t - 30 * DAY, conv.created_by);
  const daily = db.prepare(`SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS d, COUNT(*) AS n FROM messages
    WHERE conversation_id = ?1 AND kind = 'user' AND created_at >= ?2 GROUP BY d`).all(convId, start30);
  const posters = db.prepare(`SELECT m.user_id, u.username, u.display_name, COUNT(*) AS n FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.conversation_id = ?1 AND m.kind = 'user' AND m.created_at >= ?2
    GROUP BY m.user_id ORDER BY n DESC, m.user_id LIMIT 5`).all(convId, t - 30 * DAY);
  const preview = conv.is_global ? [] : db.prepare(`SELECT u.id, u.username, u.display_name FROM conversation_members cm
    JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? ORDER BY cm.joined_at, u.id LIMIT 8`).all(convId);
  const by = new Map(daily.map((r) => [r.d, num(r.n)]));
  const system = num(info.system);
  res.json({
    conversation: {
      id: conv.id,
      type: conv.type,
      kind: kindOf(conv),
      name: conv.name ?? null,
      topic: conv.topic ?? '',
      isGlobal: !!conv.is_global,
      avatarUrl: conv.avatar_url ?? null,
      theme: conv.theme ?? null,
      themeByStaff: !!conv.theme_by_staff,
      slowModeSeconds: num(conv.slow_mode_seconds),
      createdAt: conv.created_at,
      createdBy: userRef(conv.created_by, info.creator_username, info.creator_name),
      memberCount: num(info.members),
      members: preview.map((m) => ({ id: m.id, username: m.username, displayName: m.display_name })),
    },
    stats: {
      messages: Math.max(0, num(conv.message_count) - system),
      last7: num(info.last7),
      last30: num(info.last30),
      system,
      members: num(info.members),
      files: num(info.files),
      flagsOpen: num(info.open_flags),
      flagsTotal: num(info.flags),
      hidden: num(info.hidden),
      deleted: num(info.deleted),
      firstAt: info.first_at ?? null,
      lastAt: info.last_at ?? null,
    },
    daily30: Array.from({ length: 30 }, (_, i) => { const date = utcDate(start30 + i * DAY); return { date, count: by.get(date) ?? 0 }; }),
    topPosters: posters.map((p) => ({ id: p.user_id, username: p.username, displayName: p.display_name, count: num(p.n) })),
    actions: actionsFor(req.user, conv),
    deletePhrase: conv.is_global ? null : deletePhrase(conv),
    // ---- spectate ---- "Spectate live" is offered when allowed; members (and so every global channel) open it normally.
    canSpectate: !conv.is_global && spectateBlock(req.user) === null,
    isMember: !!db.prepare('SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, req.user.id),
  });
});

// ---- spectate ----
// GET /:id/spectate?before=&limit=&reason= — the conversation (serialized as the chat UI expects it) and a page of its
// messages, newest first in pages and returned oldest-first, for watching it live read-only. The first page (no
// before) starts a spectate session: it is audited as conversation.spectate (one row per admin, conversation and
// reason per hour, the viewGate rule), and socket spectate:join requires that row. Members are refused with 409 and
// open the chat normally. Nothing is written to conversation_members.
const spectateQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  reason: z.string().max(500).optional(),
});
router.get('/:id/spectate', ...staff, (req, res) => {
  const blocked = spectateBlock(req.user);
  if (blocked) throw new HttpError(403, blocked, { permission: 'spectate_conversations' });
  const convId = parseId(req.params.id);
  const conv = db.prepare('SELECT id, is_global FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global || db.prepare('SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, req.user.id)) {
    throw new HttpError(409, 'You are a member of this conversation', { member: true });
  }
  const { before, limit, reason: rawReason } = parseQuery(spectateQuery, req.query);
  const reason = String(rawReason ?? '').trim().slice(0, 500);
  if ((getSetting('safety_transcript_reason') || reason) && reason.length < 3) throw new HttpError(400, 'Please give a reason');
  if (!before) auditSpectate(req.user.id, convId, reason ? { reason } : {});
  const rows = db.prepare(`SELECT * FROM messages WHERE conversation_id = ?${before ? ' AND id < ?' : ''} ORDER BY id DESC LIMIT ?`)
    .all(convId, ...(before ? [before] : []), limit + 1);
  res.json({
    conversation: before ? undefined : serializeConversation(convId, req.user.id),
    messages: rows.slice(0, limit).reverse().map((r) => serializeMessageRow(r, req.user)),
    hasMore: rows.length > limit,
  });
});

// GET /:id/find?q=&filter=&before=&limit=&reason= — transcript search and filter chips. Newest first in pages; each
// page is returned oldest-first like the transcript. q uses the FTS index (prefix match per word).
const findQuery = z.object({
  q: z.string().trim().max(200).optional(),
  filter: z.enum(['all', 'flagged', 'hidden', 'deleted', 'attachments', 'system']).default('all'),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  reason: z.string().max(500).optional(),
});
router.get('/:id/find', ...view, (req, res) => {
  const { convId } = viewGate(req, 'transcript');
  const { q, filter, before, limit } = parseQuery(findQuery, req.query);
  const tokens = String(q ?? '').replace(/"/g, ' ').split(/\s+/).filter(Boolean).slice(0, 20);
  const match = tokens.length ? tokens.map((x) => `"${x}"*`).join(' ') : null;
  const where = ['m.conversation_id = ?'];
  const params = [convId];
  if (filter === 'flagged') { where.push('m.id IN (SELECT message_id FROM moderation_flags WHERE conversation_id = ? AND message_id IS NOT NULL)'); params.push(convId); }
  else if (filter === 'hidden') where.push('m.hidden_at IS NOT NULL');
  else if (filter === 'deleted') where.push('m.deleted_at IS NOT NULL');
  else if (filter === 'attachments') where.push('m.attachment_url IS NOT NULL');
  else if (filter === 'system') where.push(`m.kind = 'system'`);
  const from = match ? 'messages_fts JOIN messages m ON m.id = messages_fts.rowid' : 'messages m';
  if (match) { where.push('messages_fts MATCH ?'); params.push(match); }
  const whereSql = where.join(' AND ');
  const total = before ? null : num(db.prepare(`SELECT COUNT(*) AS n FROM ${from} WHERE ${whereSql}`).get(...params).n);
  const rows = db.prepare(`SELECT m.* FROM ${from} WHERE ${whereSql}${before ? ' AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT ?`)
    .all(...params, ...(before ? [before] : []), limit + 1);
  res.json({
    messages: rows.slice(0, limit).reverse().map((r) => serializeMessageRow(r, req.user)),
    hasMore: rows.length > limit,
    total,
  });
});

// GET /:id/at?t=<ms>&reason= — the first message at or after a time (for "jump to date"), else the last one before it.
const atQuery = z.object({ t: z.coerce.number().int().min(0), reason: z.string().max(500).optional() });
router.get('/:id/at', ...view, (req, res) => {
  const { convId } = viewGate(req, 'transcript');
  const { t } = parseQuery(atQuery, req.query);
  const after = db.prepare('SELECT id FROM messages WHERE conversation_id = ? AND created_at >= ? ORDER BY created_at, id LIMIT 1').get(convId, t);
  if (after) return res.json({ messageId: after.id, exact: true });
  const last = db.prepare('SELECT id FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(convId);
  res.json({ messageId: last?.id ?? null, exact: false });
});

// GET /:id/members?q=&page=&reason= — group role, nickname, joined, last read, notify state, message count, and
// whether the viewer may remove each member.
const membersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  reason: z.string().max(500).optional(),
});
router.get('/:id/members', ...view, (req, res) => {
  const { conv, convId } = viewGate(req, 'members');
  const { q, page } = parseQuery(membersQuery, req.query);
  const where = ['cm.conversation_id = ?'];
  const params = [convId];
  if (q) {
    const like = likeTerm(q);
    where.push(`(u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE} OR cm.nickname LIKE ? ${LIKE_ESCAPE})`);
    params.push(like, like, like);
  }
  const whereSql = where.join(' AND ');
  const total = num(db.prepare(`SELECT COUNT(*) AS n FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE ${whereSql}`).get(...params).n);
  const rows = db.prepare(`SELECT cm.user_id, cm.role AS group_role, cm.nickname, cm.joined_at, cm.last_read_message_id, cm.muted, cm.notify,
      cm.archived, cm.pinned, u.username, u.display_name, u.role, u.banned_at, u.suspended_until, lr.created_at AS last_read_at
    FROM conversation_members cm JOIN users u ON u.id = cm.user_id LEFT JOIN messages lr ON lr.id = cm.last_read_message_id
    WHERE ${whereSql}
    ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cm.joined_at, cm.user_id LIMIT ? OFFSET ?`)
    .all(...params, MEMBER_PAGE, (page - 1) * MEMBER_PAGE);
  const ids = rows.map((r) => r.user_id);
  const counts = ids.length ? db.prepare(`SELECT user_id, COUNT(*) AS n, MAX(created_at) AS last_at FROM messages
    WHERE conversation_id = ? AND kind = 'user' AND user_id IN (SELECT value FROM json_each(?)) GROUP BY user_id`).all(convId, JSON.stringify(ids)) : [];
  const countBy = new Map(counts.map((c) => [c.user_id, c]));
  const blocked = actionsFor(req.user, conv).removeMembers;
  const t = now();
  res.json({
    total,
    page,
    pageSize: MEMBER_PAGE,
    members: rows.map((r) => ({
      id: r.user_id,
      username: r.username,
      displayName: r.display_name,
      siteRole: r.role,
      banned: !!r.banned_at,
      suspended: !!(r.suspended_until && r.suspended_until > t),
      groupRole: r.group_role,
      nickname: r.nickname ?? null,
      joinedAt: r.joined_at,
      lastReadMessageId: num(r.last_read_message_id) || null,
      lastReadAt: r.last_read_at ?? null,
      notify: r.notify ?? (r.muted ? 'none' : 'all'),
      muted: !!r.muted,
      archived: !!r.archived,
      pinned: !!r.pinned,
      messageCount: num(countBy.get(r.user_id)?.n),
      lastMessageAt: countBy.get(r.user_id)?.last_at ?? null,
      removable: blocked ?? (r.user_id === req.user.id ? 'You cannot remove yourself here'
        : canActOn(req.user, { id: r.user_id, role: r.role }, 'edit_users') ? null : 'You cannot act on this user'),
    })),
  });
});

// GET /:id/media?before=&limit=&reason= — attachments, newest first (idx_messages_conv_attach).
const mediaQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(36),
  reason: z.string().max(500).optional(),
});
router.get('/:id/media', ...view, (req, res) => {
  const { conv, convId } = viewGate(req, 'media');
  const { before, limit } = parseQuery(mediaQuery, req.query);
  const total = before ? null : num(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND attachment_url IS NOT NULL').get(convId).n);
  const rows = db.prepare(`SELECT m.id, m.user_id, m.attachment_url, m.attachment_name, m.attachment_type, m.created_at, m.hidden_at,
      u.username, u.display_name
    FROM messages m LEFT JOIN users u ON u.id = m.user_id
    WHERE m.conversation_id = ? AND m.attachment_url IS NOT NULL${before ? ' AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT ?`)
    .all(convId, ...(before ? [before] : []), limit + 1);
  const canDelete = actionsFor(req.user, conv).deleteFiles;
  res.json({
    total,
    hasMore: rows.length > limit,
    canDelete,
    items: rows.slice(0, limit).map((r) => ({
      messageId: r.id,
      url: r.attachment_url,
      name: r.attachment_name ?? 'file',
      type: r.attachment_type ?? null,
      kind: mediaKind(r.attachment_url, r.attachment_type),
      key: keyOfUrl(r.attachment_url),
      hidden: !!r.hidden_at,
      createdAt: r.created_at,
      author: userRef(r.user_id, r.username, r.display_name),
    })),
  });
});

// GET /:id/moderation?reason= — every flag on this conversation (open and resolved, newest 100) and, for viewers with
// view_audit, the staff actions recorded against it or its messages (newest 100).
router.get('/:id/moderation', ...view, (req, res) => {
  const { convId } = viewGate(req, 'moderation');
  const flags = db.prepare(`SELECT f.id, f.message_id, f.user_id, f.message_body, f.categories, f.severity, f.reason, f.source, f.status,
      f.created_at, f.reviewed_at, u.username, u.display_name, rp.username AS reporter_username, rp.display_name AS reporter_name,
      rv.display_name AS reviewer_name, m.hidden_at AS msg_hidden_at, m.deleted_at AS msg_deleted_at
    FROM moderation_flags f LEFT JOIN users u ON u.id = f.user_id LEFT JOIN users rp ON rp.id = f.reporter_id
    LEFT JOIN users rv ON rv.id = f.reviewed_by LEFT JOIN messages m ON m.id = f.message_id
    WHERE f.conversation_id = ? ORDER BY f.id DESC LIMIT 100`).all(convId);
  const counts = db.prepare('SELECT status, COUNT(*) AS n FROM moderation_flags WHERE conversation_id = ? GROUP BY status').all(convId);
  const byStatus = { open: 0, upheld: 0, dismissed: 0 };
  for (const c of counts) byStatus[c.status] = num(c.n);
  const canAudit = can(req.user, 'view_audit');
  const auditRows = canAudit ? db.prepare(`SELECT * FROM (
      SELECT * FROM (SELECT a.* FROM audit_log a WHERE a.target_type = 'conversation' AND a.target_id = ?1 ORDER BY a.id DESC LIMIT 100)
      UNION ALL
      SELECT * FROM (SELECT a.* FROM audit_log a WHERE a.target_type = 'message' AND json_extract(a.details, '$.conversationId') = ?1 ORDER BY a.id DESC LIMIT 100)
    ) x ORDER BY x.id DESC LIMIT 100`).all(convId) : [];
  const adminIds = [...new Set(auditRows.map((r) => r.admin_id).filter((x) => x != null))];
  const admins = adminIds.length ? db.prepare('SELECT id, display_name FROM users WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(adminIds)) : [];
  const adminName = new Map(admins.map((a) => [a.id, a.display_name]));
  const parse = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
  res.json({
    counts: { ...byStatus, total: byStatus.open + byStatus.upheld + byStatus.dismissed },
    flags: flags.map((f) => ({
      id: f.id,
      messageId: f.message_id ?? null,
      author: userRef(f.user_id, f.username, f.display_name),
      reporter: f.reporter_username ? { username: f.reporter_username, displayName: f.reporter_name } : null,
      body: String(f.message_body ?? '').slice(0, 1000),
      categories: (parse(f.categories, []) || []).filter((c) => typeof c === 'string'),
      severity: f.severity,
      reason: f.reason ?? '',
      source: f.source,
      status: f.status,
      createdAt: f.created_at,
      reviewedAt: f.reviewed_at ?? null,
      reviewer: f.reviewer_name ?? null,
      messageHidden: !!f.msg_hidden_at,
      messageDeleted: !!f.msg_deleted_at,
    })),
    audit: canAudit ? auditRows.map((r) => ({
      id: r.id,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      admin: r.admin_id == null ? null : { id: r.admin_id, displayName: adminName.get(r.admin_id) ?? 'Deleted account' },
      details: parse(r.details, {}),
      createdAt: r.created_at,
    })) : null,
  });
});

// ---------- staff actions ----------

function notifyMembers(req, convId, userIds) {
  const io = ioOf(req);
  if (!io) return;
  for (const uid of userIds) emitToUser(io, uid, 'conversation:updated', serializeConversation(convId, uid));
}
function removedFrom(req, convId, userIds) {
  const io = ioOf(req);
  if (!io) return;
  for (const uid of userIds) {
    emitToUser(io, uid, 'conversation:removed', { id: convId });
    io.in(`user:${uid}`).socketsLeave(`conv:${convId}`);
  }
}
const memberIds = (convId) => db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(convId).map((r) => r.user_id);

// POST /:id/members {username}: the site owner adds anyone (or themselves) to any group. Audited, and the group is told.
router.post('/:id/members', ...staff, (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'Only the site owner can do this');
  const convId = parseId(req.params.id);
  const { username } = parseBody(z.object({ username: z.string().trim().min(1).max(64) }), req.body);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));
  if (conv.type !== 'group') throw new HttpError(400, 'Only groups can have members added');
  const u = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username.replace(/^@/, ''));
  if (!u) throw new HttpError(404, 'No one has that username');
  if (u.banned_at) throw new HttpError(400, 'That account is banned');
  const before = memberIds(convId);
  if (before.includes(u.id)) throw new HttpError(409, 'They are already in this group');
  if (before.length >= GROUP_MAX) throw new HttpError(409, 'This group is full');
  joinMembers(req, conv, convId, u.id, [u.id], before);
  db.prepare('DELETE FROM group_bans WHERE conversation_id = ? AND user_id = ?').run(convId, u.id);
  audit(req.user.id, 'conversation.member_add', 'conversation', convId, { userId: u.id, username: u.username });
  systemMessage(ioOf(req), convId, u.id, `${isNameHeld(u) ? 'Someone' : u.display_name} was added by the site owner`);
  res.status(201).json({ displayName: u.display_name });
});

// DELETE /:id/members/:userId {reason?} — remove someone from a group (edit_users + hierarchy). Never from a global
// channel or a DM. The last member leaving deletes the group; an owner leaving hands ownership on.
const removeSchema = z.object({ reason: z.string().trim().max(500).optional() });
router.delete('/:id/members/:userId', ...staff, (req, res) => {
  assertPerm(req.user, 'edit_users');
  const convId = parseId(req.params.id);
  const targetId = parseId(req.params.userId);
  const { reason } = parseBody(removeSchema, req.body);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));
  if (conv.type !== 'group') throw new HttpError(400, 'Members cannot be removed from a direct message');
  const member = db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, targetId);
  if (!member) throw new HttpError(404, 'Member not found');
  const target = db.prepare('SELECT id, role, username FROM users WHERE id = ?').get(targetId);
  if (!target || !canActOn(req.user, target, 'edit_users')) throw new HttpError(403, 'You cannot act on this user');

  const result = tx(() => {
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(convId, targetId);
    db.prepare('INSERT OR IGNORE INTO group_bans (conversation_id, user_id) VALUES (?, ?)').run(convId, targetId);
    const remaining = db.prepare('SELECT user_id, role FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id').all(convId);
    if (remaining.length === 0) {
      db.prepare('DELETE FROM conversations WHERE id = ?').run(convId);
    } else {
      if (member.role === 'owner' && !remaining.some((r) => r.role === 'owner')) {
        db.prepare(`UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?`).run(convId, remaining[0].user_id);
      }
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), convId);
    }
    audit(req.user.id, 'conversation.member_remove', 'conversation', convId, {
      userId: targetId, username: target.username, groupRole: member.role, ...(reason ? { reason } : {}), ...(remaining.length ? {} : { conversationDeleted: true }),
    });
    return { deleted: remaining.length === 0, remaining: remaining.map((r) => r.user_id) };
  });
  removedFrom(req, convId, [targetId]);
  if (!result.deleted) notifyMembers(req, convId, result.remaining);
  res.json({ ok: true, conversationDeleted: result.deleted });
});

// PATCH /:id {name?, slowModeSeconds?, clearPhoto?, reason?} — staff settings (manage_settings). Each change is audited.
const patchSchema = z.strictObject({
  name: z.string().trim().min(1).max(60).optional(),
  slowModeSeconds: z.number().int().min(0).max(3600).optional(),
  clearPhoto: z.literal(true).optional(),
  reason: z.string().trim().max(500).optional(),
});
router.patch('/:id', ...staff, (req, res) => {
  assertPerm(req.user, 'manage_settings');
  const convId = parseId(req.params.id);
  const body = parseBody(patchSchema, req.body);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (body.name === undefined && body.slowModeSeconds === undefined && !body.clearPhoto) throw new HttpError(400, 'Nothing to change');
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations have these settings');
  if (body.name !== undefined && conv.is_global) throw new HttpError(403, `The name of ${globalLabel(conv)} cannot be changed`);
  const extra = body.reason ? { reason: body.reason } : {};
  const changes = [];
  tx(() => {
    if (body.name !== undefined && body.name !== conv.name) {
      db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(body.name, convId);
      audit(req.user.id, 'conversation.rename', 'conversation', convId, { from: conv.name, to: body.name, ...extra });
      changes.push('name');
    }
    if (body.slowModeSeconds !== undefined && body.slowModeSeconds !== num(conv.slow_mode_seconds)) {
      db.prepare('UPDATE conversations SET slow_mode_seconds = ? WHERE id = ?').run(body.slowModeSeconds, convId);
      audit(req.user.id, 'conversation.slow_mode', 'conversation', convId, { from: num(conv.slow_mode_seconds), to: body.slowModeSeconds, ...extra });
      changes.push('slowMode');
    }
    if (body.clearPhoto && conv.avatar_url) {
      db.prepare('UPDATE conversations SET avatar_url = NULL WHERE id = ?').run(convId);
      audit(req.user.id, 'conversation.photo_clear', 'conversation', convId, { url: conv.avatar_url, ...extra });
      changes.push('photo');
    }
    if (changes.length) db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), convId);
  });
  if (changes.length) notifyMembers(req, convId, memberIds(convId));
  const after = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  res.json({
    changes,
    conversation: { id: convId, name: after.name ?? null, slowModeSeconds: num(after.slow_mode_seconds), avatarUrl: after.avatar_url ?? null },
    actions: actionsFor(req.user, after),
  });
});

// DELETE /:id {confirm, reason?} — deletes the conversation and all its messages (manage_settings + base-role
// delete_messages). `confirm` must be the phrase from the overview (the group name, or "delete"). Never a global channel.
const deleteSchema = z.object({ confirm: z.string().max(200), reason: z.string().trim().max(500).optional() });
router.delete('/:id', ...staff, (req, res) => {
  assertPerm(req.user, 'manage_settings');
  if (!basePermissions(req.user).includes('delete_messages')) {
    throw new HttpError(403, 'You need the delete messages permission (from your role) to delete a conversation', { permission: 'delete_messages' });
  }
  const convId = parseId(req.params.id);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global) throw new HttpError(403, `${cap(globalLabel(conv))} cannot be deleted`);
  const { confirm, reason } = parseBody(deleteSchema, req.body);
  if (confirm.trim() !== deletePhrase(conv)) throw new HttpError(400, 'Type the confirmation phrase exactly to delete this conversation');
  requireReason(reason);
  const members = memberIds(convId);
  tx(() => {
    db.prepare('DELETE FROM conversations WHERE id = ?').run(convId);
    audit(req.user.id, 'conversation.delete', 'conversation', convId, {
      name: conv.name ?? null, type: conv.type, memberCount: members.length, messageCount: num(conv.message_count), ...(reason ? { reason } : {}),
    });
  });
  removedFrom(req, convId, members);
  res.json({ ok: true });
});

export default router;
