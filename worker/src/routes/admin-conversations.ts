import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, UserRow } from '../env';
import { all, batch, courtHidden, first, now, stmt, globalLabel, globalMembersNote } from '../db';
import { approvalGate } from '../approvals';
import { HttpError, idParam, later, need, online, parse, requireAuth, requirePerm, requireStaff, type Ctx } from '../http';
import { canActOn } from '../permissions';
import { crCol } from '../custom-roles';
import { audit, getAllSettings, permissionsFor } from '../settings';
import { viewAsBlock } from '../view-as';
import { isNameHeld, serializeMessages, perMemberConversations, serializeConversation, serializeConversations, toMe } from '../serialize';
import { spectateBlock, auditSpectate } from '../spectate'; // ---- spectate ----
import { emitToUsers } from '../hub';
import { GROUP_MAX, systemMessage } from '../groups';
import { joinMembers } from './conversations';
import { UPLOAD_KEY_RE } from '../media-cleanup';

// Port of server/src/routes/admin-conversations.js (same JSON). Mounted at /api/admin/conversations by index.ts, BEFORE
// the main admin router: paths this router does not define (GET /, GET /:id/messages) fall through to routes/admin.ts.
//
// Permissions (existing keys only):
//   every read            view_conversations (each detail view is audited as view_conversation, see viewGate)
//   remove a member       edit_users + canActOn(actor, member, 'edit_users')
//   rename / slow mode /  manage_settings
//     clear group photo
//   delete conversation   manage_settings + delete_messages from the base role
//   delete a media file   the existing DELETE /api/admin/system/files/:key (view_system + base delete_messages)
//   spectate live         spectate_conversations + the owner's spectating_enabled switch (see spectate.ts); audited
//                         as conversation.spectate. Not view_conversations: the two are granted separately.
// Global channels (#general, the suggestion box) can never be deleted, renamed here, or have members removed.
//
// D1 budget (free plan: ~50 queries and ~100 bound params per request, 5M rows read/day): each handler runs a fixed
// handful of statements (never one per row), lists use json_each, and per-conversation counts read the partial indexes
// from migration 0024 and the conversations.message_count counter.

const r = new Hono<AppEnv>();
const staff = [requireAuth, requireStaff, approvalGate] as const;
const view = [requireAuth, requireStaff, requirePerm('view_conversations')] as const;

const PAGE = 25;
const MEMBER_PAGE = 50;
const DAY = 86400000;
const VIEW_THROTTLE_MS = 60 * 60 * 1000;
const PREVIEW_MEMBERS = 6;

const num = (v: unknown) => Number(v ?? 0);
const likeTerm = (s: string) => `%${s.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
const LIKE_ESCAPE = "ESCAPE '\\'";
const utcDayStart = (t: number) => t - (((t % DAY) + DAY) % DAY);
const utcDate = (t: number) => new Date(t).toISOString().slice(0, 10);
const cap = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;

/** Zod-parses the query string; empty parameters (`?member=`) count as absent. */
function parseQuery<S extends z.ZodType>(c: Ctx, schema: S): z.infer<S> {
  const cleaned = Object.fromEntries(Object.entries(c.req.query()).filter(([, v]) => v !== ''));
  return parse(schema, cleaned, 'query');
}
async function parseBody<S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> {
  let raw: unknown = {};
  try { raw = await c.req.json(); } catch { raw = {}; }
  return parse(schema, raw ?? {}, 'body');
}

const kindOf = (cv: any) => (cv.global_kind ? cv.global_kind : cv.type);
const keyOfUrl = (url: unknown) => {
  const key = typeof url === 'string' && url.startsWith('/uploads/') ? url.slice('/uploads/'.length) : null;
  return key && UPLOAD_KEY_RE.test(key) ? key : null;
};
const mediaKind = (url: unknown, type: unknown) => {
  if (typeof url === 'string' && url.startsWith('https://static.klipy.com/')) return 'gif';
  const t = String(type ?? '');
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  return 'file';
};
const userRef = (id: number | null, username: string | null, displayName: string | null) =>
  (id == null ? null : { id, username: username ?? null, displayName: displayName ?? null });
const convRow = (c: Ctx, id: number) => first<any>(c.env.DB, 'SELECT * FROM conversations WHERE id = ?', id);
const has = (c: Ctx, perm: string) => (c.get('perms') ?? []).includes(perm);
const hasBase = (c: Ctx, perm: string) => (c.get('basePerms') ?? []).includes(perm);

/**
 * Loads the conversation for a detail view and records the view. With safety_transcript_reason on, ?reason= (>= 3
 * characters) is required. One view_conversation audit row per admin, conversation, tab and reason per hour, checked
 * against the audit log itself so it holds across isolates.
 */
async function viewGate(c: Ctx, tab: string) {
  const convId = idParam(c, 'id');
  const conv = await convRow(c, convId);
  if (!conv || courtHidden(conv, c.get('user').role)) throw new HttpError(404, 'Conversation not found');
  const reason = String(c.req.query('reason') ?? '').trim().slice(0, 500);
  const s = await getAllSettings(c.env);
  if ((s.safety_transcript_reason || reason) && reason.length < 3) throw new HttpError(400, 'Please give a reason');
  const details = reason ? { tab, reason } : { tab };
  const user = c.get('user');
  const seen = await first(c.env.DB, `SELECT 1 AS x FROM audit_log WHERE target_type = 'conversation' AND target_id = ? AND created_at > ?
    AND admin_id = ? AND action = 'view_conversation' AND details = ? LIMIT 1`, convId, now() - VIEW_THROTTLE_MS, user.id, JSON.stringify(details));
  if (!seen) await audit(c.env, user.id, 'view_conversation', 'conversation', convId, details);
  return { conv, convId };
}

/** What the viewer may do here: null = allowed, otherwise the reason it is not (shown on the disabled control). */
function actionsFor(c: Ctx, conv: any) {
  const isGroup = conv.type === 'group';
  const global = !!conv.is_global;
  const label = globalLabel(conv);
  const settings = has(c, 'manage_settings') ? null : 'Needs the Manage settings permission';
  const baseDelete = hasBase(c, 'delete_messages');
  return {
    rename: settings ?? (!isGroup ? 'Direct messages have no name' : global ? `The name of ${label} cannot be changed` : null),
    slowMode: settings ?? (!isGroup ? 'Only groups can use slow mode' : null),
    clearPhoto: settings ?? (!isGroup ? 'Direct messages have no group photo' : !conv.avatar_url ? 'This group has no photo' : null),
    delete: global ? `${cap(label)} cannot be deleted`
      : settings ?? (baseDelete ? null : 'Needs the Delete messages permission from your role'),
    removeMembers: !has(c, 'edit_users') ? 'Needs the Edit users permission'
      : global ? globalMembersNote(conv) : !isGroup ? 'Members cannot be removed from a direct message' : null,
    hideMessages: has(c, 'hide_messages') ? null : 'Needs the Hide messages permission',
    deleteMessages: has(c, 'delete_messages') ? null : 'Needs the Delete messages permission',
    deleteFiles: !has(c, 'view_system') ? 'Needs the System view permission'
      : baseDelete ? null : 'Needs the Delete messages permission from your role',
    viewAudit: has(c, 'view_audit') ? null : 'Needs the View audit log permission',
  };
}
const deletePhrase = (conv: any) => (conv.type === 'group' && conv.name ? conv.name : 'delete');

/** username, @username or #id → {id, username, displayName}, or null when nobody matches. */
async function resolveUser(c: Ctx, text: string) {
  const t = text.trim().replace(/^@/, '');
  const row = /^#?\d+$/.test(t)
    ? await first<any>(c.env.DB, 'SELECT id, username, display_name FROM users WHERE id = ?', Number(t.replace('#', '')))
    : await first<any>(c.env.DB, 'SELECT id, username, display_name FROM users WHERE username = ?', t);
  return row ? { id: row.id as number, username: row.username as string, displayName: row.display_name as string } : null;
}

const LAST_SQL = '(SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1)';
const MEMBERS_SQL = '(SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id)';
const OPEN_FLAGS_SQL = `(SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id AND f.status = 'open')`;
const FLAGS_SQL = '(SELECT COUNT(*) FROM moderation_flags f WHERE f.conversation_id = c.id)';
const SORT_SQL: Record<string, (d: string) => string> = {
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
r.get('/browse', ...view, async (c) => {
  const db = c.env.DB;
  const f = parseQuery(c, listQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  const resolved: Record<'createdBy' | 'member', Awaited<ReturnType<typeof resolveUser>>> = { createdBy: null, member: null };
  const unresolved: string[] = [];
  for (const key of ['createdBy', 'member'] as const) {
    if (!f[key]) continue;
    resolved[key] = await resolveUser(c, f[key]!);
    if (!resolved[key]) unresolved.push(key);
  }
  const empty = { conversations: [] as unknown[], total: 0, page: f.page, pageSize: PAGE, filters: resolved, unresolved };
  if (unresolved.length) return c.json(empty);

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
  if (courtHidden({ global_kind: 'court' }, c.get('user').role)) where.push("c.global_kind IS NOT 'court'");
  if (f.flags === 'open') where.push(`c.id IN (SELECT conversation_id FROM moderation_flags WHERE status = 'open' AND conversation_id IS NOT NULL)`);
  const hiddenSql = 'EXISTS (SELECT 1 FROM messages h WHERE h.conversation_id = c.id AND h.hidden_at IS NOT NULL)';
  const deletedSql = 'EXISTS (SELECT 1 FROM messages d WHERE d.conversation_id = c.id AND d.deleted_at IS NOT NULL)';
  if (f.moderated === 'hidden') where.push(hiddenSql);
  else if (f.moderated === 'deleted') where.push(deletedSql);
  else if (f.moderated === 'either') where.push(`(${hiddenSql} OR ${deletedSql})`);
  const t = now();
  const since = ({ '24h': t - DAY, '7d': t - 7 * DAY, '30d': t - 30 * DAY } as Record<string, number>)[f.active];
  if (since) { where.push(`${LAST_SQL} >= ?`); params.push(since); }
  if (f.active === 'inactive') { where.push(`(${LAST_SQL} IS NULL OR ${LAST_SQL} < ?)`); params.push(t - 30 * DAY); }
  if (resolved.createdBy) { where.push('c.created_by = ?'); params.push(resolved.createdBy.id); }
  if (resolved.member) { where.push('c.id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?)'); params.push(resolved.member.id); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const dir = f.dir === 'asc' ? 'ASC' : 'DESC';

  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM conversations c ${whereSql}`, ...params),
    all<any>(db, `SELECT c.id, c.type, c.name, c.is_global, c.global_kind, c.created_at, c.created_by, c.message_count,
        cu.username AS creator_username, cu.display_name AS creator_name,
        ${MEMBERS_SQL} AS member_count, ${LAST_SQL} AS last_at, ${OPEN_FLAGS_SQL} AS open_flags, ${FLAGS_SQL} AS flags
      FROM conversations c LEFT JOIN users cu ON cu.id = c.created_by ${whereSql}
      ORDER BY ${SORT_SQL[f.sort](dir)} LIMIT ? OFFSET ?`, ...params, PAGE, (f.page - 1) * PAGE),
  ]);
  const ids = rows.filter((x) => !x.is_global).map((x) => x.id);
  const memberRows = ids.length ? await all<any>(db, `SELECT conversation_id, id, username, display_name FROM (
      SELECT cm.conversation_id, u.id, u.username, u.display_name,
        ROW_NUMBER() OVER (PARTITION BY cm.conversation_id ORDER BY cm.joined_at, u.id) AS rn
      FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id IN (SELECT value FROM json_each(?))) WHERE rn <= ${PREVIEW_MEMBERS}`, JSON.stringify(ids)) : [];
  const membersBy = new Map<number, { id: number; username: string; displayName: string }[]>();
  for (const m of memberRows) {
    if (!membersBy.has(m.conversation_id)) membersBy.set(m.conversation_id, []);
    membersBy.get(m.conversation_id)!.push({ id: m.id, username: m.username, displayName: m.display_name });
  }
  return c.json({
    ...empty,
    total: num(tot?.n),
    // ---- spectate ---- the list shows a Spectate action (one settings read)
    canSpectate: spectateBlock(c.get('user'), c.get('perms') ?? [], await getAllSettings(c.env)) === null,
    conversations: rows.map((x) => ({
      id: x.id,
      type: x.type,
      kind: kindOf(x),
      name: x.name ?? null,
      isGlobal: !!x.is_global,
      createdAt: x.created_at,
      createdBy: userRef(x.created_by, x.creator_username, x.creator_name),
      memberCount: num(x.member_count),
      messageCount: num(x.message_count),
      lastMessageAt: x.last_at ?? null,
      openFlags: num(x.open_flags),
      flags: num(x.flags),
      members: membersBy.get(x.id) ?? [],
    })),
  });
});

// GET /:id/overview?reason=
r.get('/:id/overview', ...view, async (c) => {
  const db = c.env.DB;
  const { conv, convId } = await viewGate(c, 'overview');
  const t = now();
  const start30 = utcDayStart(t) - 29 * DAY;
  const [info, daily, posters, preview] = await Promise.all([
    first<any>(db, `SELECT cu.username AS creator_username, cu.display_name AS creator_name,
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
      FROM (SELECT 1) LEFT JOIN users cu ON cu.id = ?4`, convId, t - 7 * DAY, t - 30 * DAY, conv.created_by),
    all<any>(db, `SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS d, COUNT(*) AS n FROM messages
      WHERE conversation_id = ?1 AND kind = 'user' AND created_at >= ?2 GROUP BY d`, convId, start30),
    all<any>(db, `SELECT m.user_id, u.username, u.display_name, COUNT(*) AS n FROM messages m JOIN users u ON u.id = m.user_id
      WHERE m.conversation_id = ?1 AND m.kind = 'user' AND m.created_at >= ?2
      GROUP BY m.user_id ORDER BY n DESC, m.user_id LIMIT 5`, convId, t - 30 * DAY),
    conv.is_global ? Promise.resolve([] as any[]) : all<any>(db, `SELECT u.id, u.username, u.display_name FROM conversation_members cm
      JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? ORDER BY cm.joined_at, u.id LIMIT 8`, convId),
  ]);
  const by = new Map(daily.map((x) => [x.d, num(x.n)]));
  const system = num(info?.system);
  return c.json({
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
      slowModeSeconds: num(conv.slow_mode_seconds), readOnly: !!conv.read_only,
      createdAt: conv.created_at,
      createdBy: userRef(conv.created_by, info?.creator_username ?? null, info?.creator_name ?? null),
      memberCount: num(info?.members),
      members: preview.map((m) => ({ id: m.id, username: m.username, displayName: m.display_name })),
    },
    stats: {
      messages: Math.max(0, num(conv.message_count) - system),
      last7: num(info?.last7),
      last30: num(info?.last30),
      system,
      members: num(info?.members),
      files: num(info?.files),
      flagsOpen: num(info?.open_flags),
      flagsTotal: num(info?.flags),
      hidden: num(info?.hidden),
      deleted: num(info?.deleted),
      firstAt: info?.first_at ?? null,
      lastAt: info?.last_at ?? null,
    },
    daily30: Array.from({ length: 30 }, (_, i) => { const date = utcDate(start30 + i * DAY); return { date, count: by.get(date) ?? 0 }; }),
    topPosters: posters.map((p) => ({ id: p.user_id, username: p.username, displayName: p.display_name, count: num(p.n) })),
    actions: actionsFor(c, conv),
    deletePhrase: conv.is_global ? null : deletePhrase(conv),
    // ---- spectate ---- "Spectate live" is offered when allowed; members (and so every global channel) open it normally.
    canSpectate: !conv.is_global && spectateBlock(c.get('user'), c.get('perms') ?? [], await getAllSettings(c.env)) === null,
    isMember: !!(await first(db, 'SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, c.get('user').id)),
  });
});

// ---- spectate ----
// GET /:id/spectate?before=&limit=&reason= — the conversation (serialized as the chat UI expects it) and a page of its
// messages for watching it live read-only. The first page (no before) starts a session: audited as
// conversation.spectate (one row per admin, conversation and reason per hour), which ChatHub's spectate:join requires.
// Members are refused with 409 and open the chat normally. Nothing is written to conversation_members.
// D1: settings + conversation/member check + (audit check + insert) + page + serialization (fixed handful).
const spectateQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  reason: z.string().max(500).optional(),
});
// ---- view as ---- GET /view-as/:userId -> { user, conversations }: the target's own Me and sidebar list, so the
// owner/admin UI can render "as" them (read-only; messages still load through /:id/spectate). Needs the spectate
// permission and rank over the target. Audited. D1: settings + 2 user rows + member list + serialization.
r.get('/view-as/:userId', ...staff, async (c) => {
  const user = c.get('user');
  const s = await getAllSettings(c.env);
  const blocked = spectateBlock(user, c.get('perms') ?? [], s);
  if (blocked) throw new HttpError(403, blocked, { permission: 'spectate_conversations' });
  const uid = idParam(c, 'userId');
  const target = await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, uid);
  if (!target || target.deleted_at != null) throw new HttpError(404, 'User not found');
  if (uid !== user.id && user.role !== 'owner') {
    const actor = await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, user.id);
    if (!actor || !canActOn(actor, target, 'spectate_conversations', c.get('basePerms'))) throw new HttpError(403, 'You cannot view as this account');
  }
  const on = await online(c);
  const mine = await all<{ conversation_id: number }>(c.env.DB, 'SELECT conversation_id FROM conversation_members WHERE user_id = ?', uid);
  const conversations = (await serializeConversations(c.env, mine.map((x) => x.conversation_id), uid, on)).sort((a, b) => b.updatedAt - a.updatedAt);
  // `full`: this viewer may also see the person's own pages (Home, settings, shop), through the x-view-as header.
  const actorRow = await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, user.id);
  const full = !!actorRow && (await viewAsBlock(c.env, actorRow, target)) === null;
  await audit(c.env, user.id, 'user.view_as', 'user', uid, {});
  return c.json({ user: toMe(target, on, await permissionsFor(c.env, target)), conversations, full });
});

r.get('/:id/spectate', ...staff, async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const s = await getAllSettings(c.env);
  const blocked = spectateBlock(user, c.get('perms') ?? [], s);
  if (blocked) throw new HttpError(403, blocked, { permission: 'spectate_conversations' });
  const convId = idParam(c, 'id');
  const conv = await first<{ is_global: number; member: number }>(db, `SELECT c.is_global,
      EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = ?) AS member
    FROM conversations c WHERE c.id = ?`, user.id, convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global || conv.member) throw new HttpError(409, 'You are a member of this conversation', { member: true });
  const { before, limit, reason: rawReason } = parseQuery(c, spectateQuery);
  const reason = String(rawReason ?? '').trim().slice(0, 500);
  if ((s.safety_transcript_reason || reason) && reason.length < 3) throw new HttpError(400, 'Please give a reason');
  if (!before) await auditSpectate(c.env, user.id, convId, reason ? { reason } : {});
  const on = await online(c);
  const rows = before
    ? await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, before, limit + 1)
    : await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', convId, limit + 1);
  return c.json({
    conversation: before ? undefined : await serializeConversation(c.env, convId, user.id, on),
    messages: await serializeMessages(c.env, rows.slice(0, limit).reverse(), user, on),
    hasMore: rows.length > limit,
  });
});

// GET /:id/find?q=&filter=&before=&limit=&reason=
const findQuery = z.object({
  q: z.string().trim().max(200).optional(),
  filter: z.enum(['all', 'flagged', 'hidden', 'deleted', 'attachments', 'system']).default('all'),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  reason: z.string().max(500).optional(),
});
r.get('/:id/find', ...view, async (c) => {
  const db = c.env.DB;
  const { convId } = await viewGate(c, 'transcript');
  const { q, filter, before, limit } = parseQuery(c, findQuery);
  const tokens = String(q ?? '').replace(/"/g, ' ').split(/\s+/).filter(Boolean).slice(0, 20);
  const match = tokens.length ? tokens.map((x) => `"${x}"*`).join(' ') : null;
  const where = ['m.conversation_id = ?'];
  const params: unknown[] = [convId];
  if (filter === 'flagged') { where.push('m.id IN (SELECT message_id FROM moderation_flags WHERE conversation_id = ? AND message_id IS NOT NULL)'); params.push(convId); }
  else if (filter === 'hidden') where.push('m.hidden_at IS NOT NULL');
  else if (filter === 'deleted') where.push('m.deleted_at IS NOT NULL');
  else if (filter === 'attachments') where.push('m.attachment_url IS NOT NULL');
  else if (filter === 'system') where.push(`m.kind = 'system'`);
  const from = match ? 'messages_fts JOIN messages m ON m.id = messages_fts.rowid' : 'messages m';
  if (match) { where.push('messages_fts MATCH ?'); params.push(match); }
  const whereSql = where.join(' AND ');
  const [tot, rows] = await Promise.all([
    before ? Promise.resolve(null) : first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${from} WHERE ${whereSql}`, ...params),
    all<any>(db, `SELECT m.* FROM ${from} WHERE ${whereSql}${before ? ' AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT ?`,
      ...params, ...(before ? [before] : []), limit + 1),
  ]);
  const page = rows.slice(0, limit).reverse();
  return c.json({
    messages: await serializeMessages(c.env, page, c.get('user'), await online(c)),
    hasMore: rows.length > limit,
    total: before ? null : num(tot?.n),
  });
});

// GET /:id/at?t=<ms>&reason=
const atQuery = z.object({ t: z.coerce.number().int().min(0), reason: z.string().max(500).optional() });
r.get('/:id/at', ...view, async (c) => {
  const db = c.env.DB;
  const { convId } = await viewGate(c, 'transcript');
  const { t } = parseQuery(c, atQuery);
  const after = await first<{ id: number }>(db, 'SELECT id FROM messages WHERE conversation_id = ? AND created_at >= ? ORDER BY created_at, id LIMIT 1', convId, t);
  if (after) return c.json({ messageId: after.id, exact: true });
  const last = await first<{ id: number }>(db, 'SELECT id FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', convId);
  return c.json({ messageId: last?.id ?? null, exact: false });
});

// GET /:id/members?q=&page=&reason=
const membersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  reason: z.string().max(500).optional(),
});
r.get('/:id/members', ...view, async (c) => {
  const db = c.env.DB;
  const { conv, convId } = await viewGate(c, 'members');
  const { q, page } = parseQuery(c, membersQuery);
  const where = ['cm.conversation_id = ?'];
  const params: unknown[] = [convId];
  if (q) {
    const like = likeTerm(q);
    where.push(`(u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE} OR cm.nickname LIKE ? ${LIKE_ESCAPE})`);
    params.push(like, like, like);
  }
  const whereSql = where.join(' AND ');
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE ${whereSql}`, ...params),
    all<any>(db, `SELECT cm.user_id, cm.role AS group_role, cm.nickname, cm.joined_at, cm.last_read_message_id, cm.muted, cm.notify,
        cm.archived, cm.pinned, u.id, u.username, u.display_name, u.role, u.banned_at, u.suspended_until, lr.created_at AS last_read_at, ${crCol('u')}
      FROM conversation_members cm JOIN users u ON u.id = cm.user_id LEFT JOIN messages lr ON lr.id = cm.last_read_message_id
      WHERE ${whereSql}
      ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cm.joined_at, cm.user_id LIMIT ? OFFSET ?`,
      ...params, MEMBER_PAGE, (page - 1) * MEMBER_PAGE),
  ]);
  const ids = rows.map((x) => x.user_id);
  const counts = ids.length ? await all<any>(db, `SELECT user_id, COUNT(*) AS n, MAX(created_at) AS last_at FROM messages
    WHERE conversation_id = ? AND kind = 'user' AND user_id IN (SELECT value FROM json_each(?)) GROUP BY user_id`, convId, JSON.stringify(ids)) : [];
  const countBy = new Map(counts.map((x) => [x.user_id, x]));
  const blocked = actionsFor(c, conv).removeMembers;
  const actor = c.get('user');
  const t = now();
  return c.json({
    total: num(tot?.n),
    page,
    pageSize: MEMBER_PAGE,
    members: rows.map((x) => ({
      id: x.user_id,
      username: x.username,
      displayName: x.display_name,
      siteRole: x.role,
      banned: !!x.banned_at,
      suspended: !!(x.suspended_until && x.suspended_until > t),
      groupRole: x.group_role,
      nickname: x.nickname ?? null,
      joinedAt: x.joined_at,
      lastReadMessageId: num(x.last_read_message_id) || null,
      lastReadAt: x.last_read_at ?? null,
      notify: x.notify ?? (x.muted ? 'none' : 'all'),
      muted: !!x.muted,
      archived: !!x.archived,
      pinned: !!x.pinned,
      messageCount: num(countBy.get(x.user_id)?.n),
      lastMessageAt: countBy.get(x.user_id)?.last_at ?? null,
      removable: blocked ?? (x.user_id === actor.id ? 'You cannot remove yourself here'
        : canActOn(actor, x, 'edit_users', c.get('basePerms')) ? null : 'You cannot act on this user'),
    })),
  });
});

// GET /:id/media?before=&limit=&reason=
const mediaQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(36),
  reason: z.string().max(500).optional(),
});
r.get('/:id/media', ...view, async (c) => {
  const db = c.env.DB;
  const { conv, convId } = await viewGate(c, 'media');
  const { before, limit } = parseQuery(c, mediaQuery);
  const [tot, rows] = await Promise.all([
    before ? Promise.resolve(null) : first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND attachment_url IS NOT NULL', convId),
    all<any>(db, `SELECT m.id, m.user_id, m.attachment_url, m.attachment_name, m.attachment_type, m.created_at, m.hidden_at,
        u.username, u.display_name
      FROM messages m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.conversation_id = ? AND m.attachment_url IS NOT NULL${before ? ' AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT ?`,
      convId, ...(before ? [before] : []), limit + 1),
  ]);
  return c.json({
    total: before ? null : num(tot?.n),
    hasMore: rows.length > limit,
    canDelete: actionsFor(c, conv).deleteFiles,
    items: rows.slice(0, limit).map((x) => ({
      messageId: x.id,
      url: x.attachment_url,
      name: x.attachment_name ?? 'file',
      type: x.attachment_type ?? null,
      kind: mediaKind(x.attachment_url, x.attachment_type),
      key: keyOfUrl(x.attachment_url),
      hidden: !!x.hidden_at,
      createdAt: x.created_at,
      author: userRef(x.user_id, x.username, x.display_name),
    })),
  });
});

// GET /:id/moderation?reason=
r.get('/:id/moderation', ...view, async (c) => {
  const db = c.env.DB;
  const { convId } = await viewGate(c, 'moderation');
  const canAudit = has(c, 'view_audit');
  const [flags, counts, auditRows] = await Promise.all([
    all<any>(db, `SELECT f.id, f.message_id, f.user_id, f.message_body, f.categories, f.severity, f.reason, f.source, f.status,
        f.created_at, f.reviewed_at, u.username, u.display_name, rp.username AS reporter_username, rp.display_name AS reporter_name,
        rv.display_name AS reviewer_name, m.hidden_at AS msg_hidden_at, m.deleted_at AS msg_deleted_at
      FROM moderation_flags f LEFT JOIN users u ON u.id = f.user_id LEFT JOIN users rp ON rp.id = f.reporter_id
      LEFT JOIN users rv ON rv.id = f.reviewed_by LEFT JOIN messages m ON m.id = f.message_id
      WHERE f.conversation_id = ? ORDER BY f.id DESC LIMIT 100`, convId),
    all<any>(db, 'SELECT status, COUNT(*) AS n FROM moderation_flags WHERE conversation_id = ? GROUP BY status', convId),
    canAudit ? all<any>(db, `SELECT x.*, u.display_name AS admin_name FROM (
        SELECT * FROM (SELECT a.* FROM audit_log a WHERE a.target_type = 'conversation' AND a.target_id = ?1 ORDER BY a.id DESC LIMIT 100)
        UNION ALL
        SELECT * FROM (SELECT a.* FROM audit_log a WHERE a.target_type = 'message' AND json_extract(a.details, '$.conversationId') = ?1 ORDER BY a.id DESC LIMIT 100)
      ) x LEFT JOIN users u ON u.id = x.admin_id ORDER BY x.id DESC LIMIT 100`, convId) : Promise.resolve([] as any[]),
  ]);
  const byStatus: Record<string, number> = { open: 0, upheld: 0, dismissed: 0 };
  for (const x of counts) byStatus[x.status] = num(x.n);
  const parseJson = (s: string, fb: unknown) => { try { return JSON.parse(s); } catch { return fb; } };
  return c.json({
    counts: { open: byStatus.open, upheld: byStatus.upheld, dismissed: byStatus.dismissed, total: byStatus.open + byStatus.upheld + byStatus.dismissed },
    flags: flags.map((f) => ({
      id: f.id,
      messageId: f.message_id ?? null,
      author: userRef(f.user_id, f.username, f.display_name),
      reporter: f.reporter_username ? { username: f.reporter_username, displayName: f.reporter_name } : null,
      body: String(f.message_body ?? '').slice(0, 1000),
      categories: ((parseJson(f.categories, []) as unknown[]) || []).filter((x) => typeof x === 'string'),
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
    audit: canAudit ? auditRows.map((a) => ({
      id: a.id,
      action: a.action,
      targetType: a.target_type,
      targetId: a.target_id,
      admin: a.admin_id == null ? null : { id: a.admin_id, displayName: a.admin_name ?? 'Deleted account' },
      details: parseJson(a.details, {}),
      createdAt: a.created_at,
    })) : null,
  });
});

// ---------- staff actions ----------

const memberIdsOf = async (c: Ctx, convId: number) =>
  (await all<{ user_id: number }>(c.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', convId)).map((x) => x.user_id);
/** Each member gets their own serialized conversation (after the response). */
async function notifyMembers(c: Ctx, convId: number, userIds: number[]) {
  if (!userIds.length) return;
  const presence = await online(c);
  later(c, (async () => {
    await emitToUsers(c.env, userIds, 'conversation:updated', null, await perMemberConversations(c.env, convId, userIds, presence));
  })());
}

// POST /:id/members {username}: the site owner adds anyone (or themselves) to any group. Audited, and the group is told.
r.post('/:id/members', ...staff, async (c) => {
  const actor = c.get('user') as UserRow;
  if (actor.role !== 'owner') throw new HttpError(403, 'Only the site owner can do this');
  const db = c.env.DB;
  const convId = idParam(c, 'id');
  const { username } = await parseBody(c, z.object({ username: z.string().trim().min(1).max(64) }));
  const conv = await convRow(c, convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));
  if (conv.type !== 'group') throw new HttpError(400, 'Only groups can have members added');
  const u = await first<any>(db, 'SELECT * FROM users WHERE username = ? COLLATE NOCASE', username.replace(/^@/, ''));
  if (!u) throw new HttpError(404, 'No one has that username');
  if (u.deleted_at != null) throw new HttpError(400, 'That account is deleted');
  if (u.banned_at) throw new HttpError(400, 'That account is banned');
  const before = await memberIdsOf(c, convId);
  if (before.includes(u.id)) throw new HttpError(409, 'They are already in this group');
  if (before.length >= GROUP_MAX) throw new HttpError(409, 'This group is full');
  if (await joinMembers(c, await first<any>(db, 'SELECT * FROM conversations WHERE id = ?', convId), convId, u.id, [u.id], before)) {
    await batch(db, [
      stmt(db, 'DELETE FROM group_bans WHERE conversation_id = ? AND user_id = ?', convId, u.id),
      stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', actor.id, 'conversation.member_add', 'conversation', convId, JSON.stringify({ userId: u.id, username: u.username }), now()),
    ]);
    later(c, systemMessage(c.env, convId, u.id, `${isNameHeld(u) ? 'Someone' : u.display_name} was added by the site owner`));
  }
  return c.json({ displayName: u.display_name }, 201);
});

// DELETE /:id/members/:userId {reason?}
const removeSchema = z.object({ reason: z.string().trim().max(500).optional() });
r.delete('/:id/members/:userId', ...staff, async (c) => {
  need(c, 'edit_users');
  const db = c.env.DB;
  const convId = idParam(c, 'id');
  const targetId = idParam(c, 'userId');
  const { reason } = await parseBody(c, removeSchema);
  const conv = await convRow(c, convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));
  if (conv.type !== 'group') throw new HttpError(400, 'Members cannot be removed from a direct message');
  const [member, target] = await Promise.all([
    first<any>(db, 'SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, targetId),
    first<any>(db, `SELECT u.id, u.role, u.username, ${crCol('u')} FROM users u WHERE u.id = ?`, targetId),
  ]);
  if (!member) throw new HttpError(404, 'Member not found');
  const actor = c.get('user') as UserRow;
  if (!target || !canActOn(actor, target, 'edit_users', c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this user');

  const remaining = await all<{ user_id: number; role: string }>(db,
    'SELECT user_id, role FROM conversation_members WHERE conversation_id = ? AND user_id != ? ORDER BY joined_at, user_id', convId, targetId);
  const details = {
    userId: targetId, username: target.username, groupRole: member.role, ...(reason ? { reason } : {}), ...(remaining.length ? {} : { conversationDeleted: true }),
  };
  const auditSql = 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)';
  const stmts = [stmt(db, 'DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, targetId),
    stmt(db, 'INSERT OR IGNORE INTO group_bans (conversation_id, user_id) VALUES (?, ?)', convId, targetId)];
  if (!remaining.length) {
    stmts.push(stmt(db, 'DELETE FROM conversations WHERE id = ?', convId));
  } else {
    if (member.role === 'owner' && !remaining.some((x) => x.role === 'owner')) {
      stmts.push(stmt(db, `UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?`, convId, remaining[0].user_id));
    }
    stmts.push(stmt(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', now(), convId));
  }
  stmts.push(stmt(db, auditSql, actor.id, 'conversation.member_remove', 'conversation', convId, JSON.stringify(details), now()));
  await batch(db, stmts);
  later(c, emitToUsers(c.env, [targetId], 'conversation:removed', { id: convId }));
  if (remaining.length) await notifyMembers(c, convId, remaining.map((x) => x.user_id));
  return c.json({ ok: true, conversationDeleted: !remaining.length });
});

// PATCH /:id {name?, slowModeSeconds?, clearPhoto?, reason?}
const patchSchema = z.strictObject({
  name: z.string().trim().min(1).max(60).optional(),
  slowModeSeconds: z.number().int().min(0).max(3600).optional(),
  clearPhoto: z.literal(true).optional(),
  reason: z.string().trim().max(500).optional(),
});
r.patch('/:id', ...staff, async (c) => {
  need(c, 'manage_settings');
  const db = c.env.DB;
  const convId = idParam(c, 'id');
  const body = await parseBody(c, patchSchema);
  const conv = await convRow(c, convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (body.name === undefined && body.slowModeSeconds === undefined && !body.clearPhoto) throw new HttpError(400, 'Nothing to change');
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations have these settings');
  if (body.name !== undefined && conv.is_global) throw new HttpError(403, `The name of ${globalLabel(conv)} cannot be changed`);
  const actorId = c.get('user').id;
  const extra = body.reason ? { reason: body.reason } : {};
  const t = now();
  const auditSql = 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)';
  const stmts: D1PreparedStatement[] = [];
  const changes: string[] = [];
  const after = { name: conv.name ?? null, slowModeSeconds: num(conv.slow_mode_seconds), avatarUrl: conv.avatar_url ?? null };
  if (body.name !== undefined && body.name !== conv.name) {
    stmts.push(stmt(db, 'UPDATE conversations SET name = ? WHERE id = ?', body.name, convId),
      stmt(db, auditSql, actorId, 'conversation.rename', 'conversation', convId, JSON.stringify({ from: conv.name, to: body.name, ...extra }), t));
    changes.push('name');
    after.name = body.name;
  }
  if (body.slowModeSeconds !== undefined && body.slowModeSeconds !== num(conv.slow_mode_seconds)) {
    stmts.push(stmt(db, 'UPDATE conversations SET slow_mode_seconds = ? WHERE id = ?', body.slowModeSeconds, convId),
      stmt(db, auditSql, actorId, 'conversation.slow_mode', 'conversation', convId, JSON.stringify({ from: num(conv.slow_mode_seconds), to: body.slowModeSeconds, ...extra }), t));
    changes.push('slowMode');
    after.slowModeSeconds = body.slowModeSeconds;
  }
  if (body.clearPhoto && conv.avatar_url) {
    stmts.push(stmt(db, 'UPDATE conversations SET avatar_url = NULL WHERE id = ?', convId),
      stmt(db, auditSql, actorId, 'conversation.photo_clear', 'conversation', convId, JSON.stringify({ url: conv.avatar_url, ...extra }), t));
    changes.push('photo');
    after.avatarUrl = null;
  }
  if (stmts.length) {
    stmts.push(stmt(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId));
    await batch(db, stmts);
    await notifyMembers(c, convId, await memberIdsOf(c, convId));
  }
  return c.json({
    changes,
    conversation: { id: convId, ...after },
    actions: actionsFor(c, { ...conv, name: after.name, slow_mode_seconds: after.slowModeSeconds, avatar_url: after.avatarUrl }),
  });
});

// DELETE /:id {confirm, reason?}
const deleteSchema = z.object({ confirm: z.string().max(200), reason: z.string().trim().max(500).optional() });
r.delete('/:id', ...staff, async (c) => {
  need(c, 'manage_settings');
  if (!hasBase(c, 'delete_messages')) {
    throw new HttpError(403, 'You need the delete messages permission (from your role) to delete a conversation', { permission: 'delete_messages' });
  }
  const db = c.env.DB;
  const convId = idParam(c, 'id');
  const conv = await convRow(c, convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (conv.is_global) throw new HttpError(403, `${cap(globalLabel(conv))} cannot be deleted`);
  const { confirm, reason } = await parseBody(c, deleteSchema);
  if (confirm.trim() !== deletePhrase(conv)) throw new HttpError(400, 'Type the confirmation phrase exactly to delete this conversation');
  const s = await getAllSettings(c.env);
  if (s.safety_require_reason && String(reason ?? '').trim().length < 3) throw new HttpError(400, 'Please give a reason');
  const members = await memberIdsOf(c, convId);
  const details = { name: conv.name ?? null, type: conv.type, memberCount: members.length, messageCount: num(conv.message_count), ...(reason ? { reason } : {}) };
  await batch(db, [
    stmt(db, 'DELETE FROM conversations WHERE id = ?', convId),
    stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
      c.get('user').id, 'conversation.delete', 'conversation', convId, JSON.stringify(details), now()),
  ]);
  later(c, emitToUsers(c.env, members, 'conversation:removed', { id: convId }));
  return c.json({ ok: true });
});

export default r;
