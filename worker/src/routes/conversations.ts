// Port of server/src/routes/conversations.js. Mounted at /api/conversations.
import { enforceSiteSend } from '../site-control'; // ---- 1.5 ----
import { crCol } from '../custom-roles';
// Realtime: no rooms. Membership is read from D1 at emit time; per-viewer conversation payloads come from
// perMemberConversations; all fan-out runs after the response via later().
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, batch, first, globalLabel, globalMembersNote, now, run, stmt } from '../db';
import { assertCanPost, body, query, requireAuth, requireMember, later, online, HttpError, isBlockedBetween, type Ctx } from '../http';
import { perMemberConversations, serializeConversation, serializeConversations, serializeMessages, serializeMessageForViewers, toPublicUser } from '../serialize';
import { GROUP_MAX } from '../groups';
import { conversationMemberIds, emitToConversation, emitToUsers } from '../hub';
import { isSiteAdmin, isStaff } from '../permissions';
import { getAllSettings } from '../settings';
import { screenBlocklist } from '../blocklist';
import { THEMES, THEME_IDS, isUltraEffect, themesUnlockedForAll } from '../themes';

const r = new Hono<AppEnv>();
r.use(requireAuth);

function parseId(value: string | undefined) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

const insertConvSql = 'INSERT INTO conversations (type, name, topic, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)';
const insertOwnerSql = 'INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, \'owner\', ?)';
// One statement inserts many members (keeps D1's bound-parameter limit out of play): ids come in as a JSON array.
const insertMembersSql = "INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) SELECT ?, value, 'member', ? FROM json_each(?)";
const findDmSql = `SELECT c.id FROM conversations c
  JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
  JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
  WHERE c.type = 'dm' AND (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) = 2
  ORDER BY c.id LIMIT 1`;

/** Ids of the users in `ids` that exist (one query, JSON list instead of an IN list of bound params). */
async function existingUserIds(c: Ctx, ids: number[]) {
  const rows = await all<{ id: number }>(c.env.DB, 'SELECT id FROM users WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  return new Set(rows.map((x) => x.id));
}

/** Emit a conversation event: each recipient gets their own serialized view. Runs after the response. */
async function emitConv(c: Ctx, convId: number, event: string, userIds: number[]) {
  if (!userIds.length) return;
  const presence = await online(c);
  later(c, (async () => {
    await emitToUsers(c.env, userIds, event, null, await perMemberConversations(c.env, convId, userIds, presence));
  })());
}

// --- schemas ---
const searchQuery = z.object({ q: z.string().max(200).optional().default('') });
const posId = z.coerce.number().int().positive();
const createSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('dm'), userId: posId }),
  z.object({
    type: z.literal('group'),
    name: z.string().trim().min(1).max(60),
    memberIds: z.array(posId).max(200),
    topic: z.string().trim().max(280).optional(),
  }),
]);
const patchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  topic: z.string().trim().max(280).optional(),
  slowModeSeconds: z.number().int().min(0).max(3600).optional(),
  theme: z.string().max(32).nullable().optional(), // per-chat palette id; null = each member's own theme
  avatarUrl: z.string().regex(/^\/uploads\/[A-Za-z0-9._-]{1,128}$/, 'must be an uploaded image').nullable().optional(), // group photo
});
const mediaQuery = z.object({
  kind: z.enum(['images', 'files', 'links']).default('images'),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const addMembersSchema = z.object({ userIds: z.array(posId).min(1).max(200) });
const readSchema = z.object({ messageId: z.coerce.number().int().min(0) });
const muteSchema = z.object({ muted: z.boolean() });

/** GET /search/messages. Exported so messages.ts can hand the search URL (which its :id route also matches) to it. */
/**
 * Message search. Plain words go to full-text search; these filters narrow it (and work on their own too):
 *   from:@handle   has:image|gif|file|voice|video|link   before:YYYY-MM-DD   after:YYYY-MM-DD   (on:YYYY-MM-DD)
 * Only conversations the viewer belongs to are searched.
 */
export async function searchMessagesHandler(c: Ctx) {
  const { q } = query(c, searchQuery);
  const words: string[] = [];
  const where: string[] = ['m.deleted_at IS NULL', 'm.hidden_at IS NULL', "m.kind = 'user'"];
  const params: unknown[] = [];
  let filtered = false;
  const day = (v: string) => { const t = Date.parse(`${v}T00:00:00Z`); return Number.isFinite(t) ? t : null; };
  for (const raw of String(q).replace(/"/g, ' ').split(/\s+/).filter(Boolean).slice(0, 24)) {
    const m = /^(from|has|before|after|on):(.+)$/i.exec(raw);
    if (!m) { words.push(raw); continue; }
    const [, key, val] = [m[0], m[1].toLowerCase(), m[2]];
    if (key === 'from') {
      const u = await first<{ id: number }>(c.env.DB, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE AND deleted_at IS NULL', val.replace(/^@/, ''));
      if (!u) return c.json({ results: [] });
      where.push('m.user_id = ?'); params.push(u.id); filtered = true;
    } else if (key === 'has') {
      const v = val.toLowerCase();
      const cond: Record<string, string> = {
        image: "m.attachment_type LIKE 'image/%' AND m.attachment_url NOT LIKE 'https://static.klipy.com/%'",
        gif: "m.attachment_url LIKE 'https://static.klipy.com/%'",
        file: 'm.attachment_url IS NOT NULL',
        voice: "m.attachment_type LIKE 'audio/%'",
        video: "m.attachment_type LIKE 'video/%'",
        link: "(m.body LIKE '%http://%' OR m.body LIKE '%https://%')",
      };
      if (!cond[v]) { words.push(raw); continue; }
      where.push(`(${cond[v]})`); filtered = true;
    } else {
      const t = day(val);
      if (t == null) { words.push(raw); continue; }
      if (key === 'before') { where.push('m.created_at < ?'); params.push(t); }
      else if (key === 'after') { where.push('m.created_at >= ?'); params.push(t + 86_400_000); }
      else { where.push('m.created_at >= ? AND m.created_at < ?'); params.push(t, t + 86_400_000); }
      filtered = true;
    }
  }
  if (!words.length && !filtered) return c.json({ results: [] });
  const me = c.get('user').id;
  const rows = words.length
    ? await all<any>(c.env.DB, `SELECT m.* FROM messages_fts
        JOIN messages m ON m.id = messages_fts.rowid
        JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
        WHERE messages_fts MATCH ? AND ${where.join(' AND ')}
        ORDER BY m.id DESC LIMIT 50`, me, words.slice(0, 20).map((t) => `"${t}"*`).join(' '), ...params)
    : await all<any>(c.env.DB, `SELECT m.* FROM messages m
        JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
        WHERE ${where.join(' AND ')}
        ORDER BY m.id DESC LIMIT 50`, me, ...params);
  return c.json({ results: await serializeMessages(c.env, rows, null, await online(c)) });
}
r.get('/search/messages', searchMessagesHandler);

// --- list ---
r.get('/', async (c) => {
  const me = c.get('user').id;
  const at = Date.now();
  // ?since= : only chats that changed after that moment (the check right after connecting; usually none, one query).
  const since = Number(c.req.query('since')) || 0;
  const [mine, on] = await Promise.all([
    since
      ? all<{ conversation_id: number }>(c.env.DB, 'SELECT cm.conversation_id FROM conversation_members cm JOIN conversations v ON v.id = cm.conversation_id WHERE cm.user_id = ? AND v.updated_at > ?', me, since)
      : all<{ conversation_id: number }>(c.env.DB, 'SELECT conversation_id FROM conversation_members WHERE user_id = ?', me),
    online(c),
  ]);
  const conversations = (await serializeConversations(c.env, mine.map((x) => x.conversation_id), me, on))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return c.json({ conversations, at });
});

// --- create ---
r.post('/', async (c) => {
  const user = c.get('user');
  const me = user.id;
  const input = await body(c, createSchema);
  const t = now();
  const db = c.env.DB;

  assertCanPost(user);
  if (input.type === 'dm') await enforceSiteSend(c.env, user, { type: 'dm' }); // ---- 1.5 ----
  if (input.type === 'dm' && !isStaff(user.role) && (await getAllSettings(c.env)).dms_locked === true) {
    throw new HttpError(403, 'Direct messages are paused by staff right now');
  }
  if (input.type === 'dm') {
    if (input.userId === me) throw new HttpError(400, 'Cannot direct message yourself');
    if (!(await first(db, 'SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', input.userId))) throw new HttpError(404, 'User not found');
    if (await isBlockedBetween(c, me, input.userId)) throw new HttpError(403, 'You cannot message this user');
    const existing = await first<{ id: number }>(db, findDmSql, me, input.userId);
    if (existing) return c.json({ conversation: await serializeConversation(c.env, existing.id, me, await online(c)) }, 200);
    const convId = (await run(db, insertConvSql, 'dm', null, '', me, t, t)).lastInsertRowid;
    try {
      await run(db, insertMembersSql, convId, t, JSON.stringify([me, input.userId]));
    } catch (err) {
      await run(db, 'DELETE FROM conversations WHERE id = ?', convId); // no interactive tx: undo the orphan row
      throw err;
    }
    await emitConv(c, convId, 'conversation:new', [me, input.userId]);
    return c.json({ conversation: await serializeConversation(c.env, convId, me, await online(c)) }, 201);
  }

  // group
  const others = [...new Set(input.memberIds)].filter((id) => id !== me);
  const existing = await existingUserIds(c, others);
  for (const uid of others) {
    if (!existing.has(uid)) throw new HttpError(400, `memberIds: user ${uid} does not exist`);
  }
  const convId = (await run(db, insertConvSql, 'group', input.name, input.topic ?? '', me, t, t)).lastInsertRowid;
  try {
    await batch(db, [
      stmt(db, insertOwnerSql, convId, me, t),
      stmt(db, insertMembersSql, convId, t, JSON.stringify(others)),
    ]);
  } catch (err) {
    await run(db, 'DELETE FROM conversations WHERE id = ?', convId);
    throw err;
  }
  await emitConv(c, convId, 'conversation:new', [me, ...others]);
  return c.json({ conversation: await serializeConversation(c.env, convId, me, await online(c)) }, 201);
});

// --- get one ---
r.get('/:id', async (c) => {
  const convId = parseId(c.req.param('id'));
  await requireMember(c, convId);
  return c.json({ conversation: await serializeConversation(c.env, convId, c.get('user').id, await online(c)) });
});

// --- rename / topic (group, owner/admin) and slow mode (group owner/admin, or site admin) ---
r.patch('/:id', async (c) => {
  const me = c.get('user').id;
  const siteAdmin = isSiteAdmin(c.get('user').role);
  const input = await body(c, patchSchema);
  const convId = parseId(c.req.param('id'));
  const conv = await first<any>(c.env.DB, 'SELECT * FROM conversations WHERE id = ?', convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  const member = await first<any>(c.env.DB, 'SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, me);
  const { name, topic, slowModeSeconds, avatarUrl, theme } = input;
  const editsText = name !== undefined || topic !== undefined || avatarUrl !== undefined;
  // Only a site admin may change slow mode without being a member of the conversation.
  if (!member && (editsText || !siteAdmin)) throw new HttpError(403, 'Not a member of this conversation');
  // The suggestion box has no owner: site staff (owner/admin) moderate it instead.
  const groupMod = !!member && conv.type === 'group' && (conv.is_global ? siteAdmin : ['owner', 'admin'].includes(member.role));
  if (slowModeSeconds !== undefined && conv.type !== 'group') throw new HttpError(400, 'Only group conversations can use slow mode');
  if (editsText) {
    if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can be edited');
    if (conv.is_global && !siteAdmin) throw new HttpError(403, `Only staff can edit ${globalLabel(conv)}`);
    // Any member may rename a group or change its topic/photo (iMessage-style); slow mode stays owner/admin.
  }
  if (slowModeSeconds !== undefined && !siteAdmin && !groupMod) throw new HttpError(403, 'Owner or admin only');
  let themeText: string | null = null;
  let staffTheme = 0; // ---- chatfx ---- 1 when staff set a theme that not every member has unlocked
  if (theme !== undefined) {
    if (!member) throw new HttpError(403, 'Not a member of this conversation');
    if (conv.is_global && !siteAdmin) throw new HttpError(403, `Only staff can edit ${globalLabel(conv)}`);
    if (theme !== null) {
      if (!THEME_IDS.includes(theme)) throw new HttpError(400, 'Unknown theme');
      // Owner/admin override: staff may set any theme, unlocked or not.
      const everyoneHasIt = (await chatThemeAvailability(c, conv, convId)).has(theme);
      if (!siteAdmin && !everyoneHasIt) throw new HttpError(403, 'Not everyone in this chat has unlocked that theme yet');
      if (siteAdmin && !everyoneHasIt) staffTheme = 1; // ---- chatfx ----
    }
    const actorName = c.get('user').display_name ?? 'Someone';
    themeText = theme === null ? `${actorName} reset the chat theme` : `${actorName} changed the chat theme to ${THEMES.find((t) => t.id === theme)!.name}`;
  }

  const stmts: D1PreparedStatement[] = [];
  if (name !== undefined) stmts.push(stmt(c.env.DB, 'UPDATE conversations SET name = ? WHERE id = ?', name, convId));
  if (topic !== undefined) stmts.push(stmt(c.env.DB, 'UPDATE conversations SET topic = ? WHERE id = ?', topic, convId));
  if (avatarUrl !== undefined) stmts.push(stmt(c.env.DB, 'UPDATE conversations SET avatar_url = ? WHERE id = ?', avatarUrl, convId));
  if (slowModeSeconds !== undefined) stmts.push(stmt(c.env.DB, 'UPDATE conversations SET slow_mode_seconds = ? WHERE id = ?', slowModeSeconds, convId));
  const t = now();
  if (themeText !== null) {
    stmts.push(stmt(c.env.DB, 'UPDATE conversations SET theme = ?, theme_by_staff = ? WHERE id = ?', theme as string | null, staffTheme, convId));
    stmts.push(stmt(c.env.DB, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')", convId, me, themeText, t));
  }
  stmts.push(stmt(c.env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId));
  await batch(c.env.DB, stmts);
  if (themeText !== null) await emitThemeMessage(c, convId, me);
  await emitConv(c, convId, 'conversation:updated', await conversationMemberIds(c.env, convId));
  return c.json({ conversation: await serializeConversation(c.env, convId, me, await online(c)) });
});

/** Theme ids usable in this chat. The suggestion box (every user is a member) only allows free themes. */
async function chatThemeAvailability(c: Ctx, conv: any, convId: number) {
  if (conv.is_global) return new Set(THEMES.filter((t) => !t.req).map((t) => t.id));
  return themesUnlockedForAll(c.env, await conversationMemberIds(c.env, convId));
}

/** Pushes the just-inserted theme system message to every member (after the response). */
async function emitThemeMessage(c: Ctx, convId: number, me: number) {
  const db = c.env.DB;
  const mid = (await first<{ id: number }>(db, "SELECT MAX(id) AS id FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = 'system'", convId, me))?.id;
  if (!mid) return;
  const presence = await online(c);
  later(c, (async () => {
    const row = await first<any>(db, 'SELECT * FROM messages WHERE id = ?', mid);
    if (!row) return;
    const viewers = await all<{ id: number; role: string }>(db,
      'SELECT u.id AS id, u.role AS role FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?', convId);
    await emitToUsers(c.env, viewers.map((v) => v.id), 'message:new', null, await serializeMessageForViewers(c.env, row, viewers, presence));
  })());
}

// GET /:id/themes -> {themes:[{id,name,availableForAll}], current} for the chat theme picker
r.get('/:id/themes', async (c) => {
  const convId = parseId(c.req.param('id'));
  const { conv } = await requireMember(c, convId);
  const ok = await chatThemeAvailability(c, conv, convId);
  return c.json({ themes: THEMES.filter((t) => !isUltraEffect(t.id)).map((t) => ({ id: t.id, name: t.name, availableForAll: ok.has(t.id) })), current: conv.theme ?? null, canOverride: isSiteAdmin(c.get('user').role) });
});

/** Adds people to a group and tells everyone. `by` posts the theme-reset note, if any. False = someone else added them first. */
export async function joinMembers(c: Ctx, conv: any, convId: number, by: number, added: number[], before: number[]): Promise<boolean> {
  const t = now();
  const [ins] = await batch(c.env.DB, [
    stmt(c.env.DB, insertMembersSql, convId, t, JSON.stringify(added)),
    stmt(c.env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId),
  ]);
  if (!ins.meta.changes) return false;
  // ---- chatfx ---- re-check the chat theme against the new members (staff-set themes are exempt)
  if (conv.theme && !conv.theme_by_staff) {
    const name = THEMES.find((x) => x.id === conv.theme)?.name ?? conv.theme;
    if (!(await chatThemeAvailability(c, conv, convId)).has(conv.theme)) {
      await batch(c.env.DB, [
        stmt(c.env.DB, 'UPDATE conversations SET theme = NULL, theme_by_staff = 0 WHERE id = ?', convId),
        stmt(c.env.DB, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')", convId, by, `Chat theme reset: not everyone has ${name}`, t),
      ]);
      await emitThemeMessage(c, convId, by);
    }
  }
  await emitConv(c, convId, 'conversation:new', added);
  await emitConv(c, convId, 'conversation:updated', before);
  return true;
}

// --- add members (group, owner/admin) ---
r.post('/:id/members', async (c) => {
  const me = c.get('user').id;
  const input = await body(c, addMembersSchema);
  const convId = parseId(c.req.param('id'));
  const { conv, member } = await requireMember(c, convId);
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can have members added');
  const manager = ['owner', 'admin'].includes(member.role) || c.get('user').role === 'owner'; // the site owner can always add
  assertCanPost(c.get('user'));

  const ids = [...new Set(input.userIds)];
  const existing = await existingUserIds(c, ids);
  for (const uid of ids) {
    if (!existing.has(uid)) throw new HttpError(400, `userIds: user ${uid} does not exist`);
  }
  const before = await conversationMemberIds(c.env, convId);
  const beforeSet = new Set(before);
  const added = ids.filter((id) => !beforeSet.has(id));
  if (added.length && before.length + added.length > GROUP_MAX) throw new HttpError(409, 'This group is full');
  if (!manager && added.length) { // any member can add people, except someone an admin removed or someone they have a block with
    if (await first(c.env.DB, 'SELECT 1 AS x FROM group_bans WHERE conversation_id = ? AND user_id IN (SELECT value FROM json_each(?))', convId, JSON.stringify(added))) throw new HttpError(403, 'An admin removed them from this group, so only an admin can add them back');
    for (const uid of added) if (await isBlockedBetween(c, me, uid)) throw new HttpError(403, 'You cannot add this person');
  }
  if (added.length > 0) {
    await joinMembers(c, conv, convId, me, added, before);
    await run(c.env.DB, 'DELETE FROM group_bans WHERE conversation_id = ? AND user_id IN (SELECT value FROM json_each(?))', convId, JSON.stringify(added));
  }
  return c.json({ conversation: await serializeConversation(c.env, convId, me, await online(c)) });
});

// --- remove member / leave ---
r.delete('/:id/members/:userId', async (c) => {
  const me = c.get('user').id;
  const db = c.env.DB;
  const convId = parseId(c.req.param('id'));
  const targetId = parseId(c.req.param('userId'));
  const { conv, member } = await requireMember(c, convId);
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));

  if (targetId !== me) {
    if (conv.type !== 'group') throw new HttpError(400, 'Cannot remove others from a direct message');
    if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');
  }

  const target = await first<any>(db, 'SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, targetId);
  if (!target) throw new HttpError(404, 'Member not found');
  if (targetId !== me && member.role === 'admin' && ['owner', 'admin'].includes(target.role)) {
    throw new HttpError(403, 'Admins cannot remove owners or admins');
  }
  const remaining = await all<{ user_id: number; role: string }>(db,
    'SELECT user_id, role FROM conversation_members WHERE conversation_id = ? AND user_id != ? ORDER BY joined_at, user_id', convId, targetId);

  let deleted = false;
  if (remaining.length === 0) {
    deleted = true;
    await batch(db, [
      stmt(db, 'DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, targetId),
      stmt(db, 'DELETE FROM conversations WHERE id = ?', convId),
    ]);
  } else {
    const stmts = [stmt(db, 'DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, targetId)];
    if (target.role === 'owner' && !remaining.some((x) => x.role === 'owner')) {
      stmts.push(stmt(db, "UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?", convId, remaining[0].user_id));
    }
    if (targetId !== me) stmts.push(stmt(db, 'INSERT OR IGNORE INTO group_bans (conversation_id, user_id) VALUES (?, ?)', convId, targetId)); // the invite link stops working for them
    stmts.push(stmt(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', now(), convId));
    await batch(db, stmts);
  }

  later(c, emitToUsers(c.env, [targetId], 'conversation:removed', { id: convId }));
  if (!deleted) await emitConv(c, convId, 'conversation:updated', remaining.map((x) => x.user_id).filter((id) => id !== targetId));
  return c.body(null, 204);
});

// --- nickname (any member can set or clear any member's nickname, in this conversation only) ---
const nicknameSchema = z.object({ nickname: z.string().max(200).nullable() });
const NICK_WINDOW_MS = 60_000;
const NICK_LIMIT = 20;
/** Best-effort per-isolate limiter (Workers share no memory between isolates). */
const nickHits = new Map<number, number[]>();
function nicknameRateLimit(userId: number) {
  const t = Date.now();
  const recent = (nickHits.get(userId) ?? []).filter((x) => t - x < NICK_WINDOW_MS);
  if (recent.length >= NICK_LIMIT) throw new HttpError(429, 'Too many nickname changes, try again in a minute');
  recent.push(t);
  nickHits.set(userId, recent);
  if (nickHits.size > 5000) for (const [k, v] of nickHits) if (!v.some((x) => t - x < NICK_WINDOW_MS)) nickHits.delete(k);
}

r.patch('/:id/members/:userId', async (c) => {
  const user = c.get('user');
  const me = user.id;
  const db = c.env.DB;
  const input = await body(c, nicknameSchema);
  const convId = parseId(c.req.param('id'));
  const targetId = parseId(c.req.param('userId'));
  const { conv } = await requireMember(c, convId);
  if (conv.is_global) throw new HttpError(403, `Nicknames are not available in ${globalLabel(conv)}`);
  const target = await first<any>(db, 'SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, targetId);
  if (!target) throw new HttpError(404, 'Member not found');
  if (targetId !== me && await isBlockedBetween(c, me, targetId)) throw new HttpError(403, "You cannot change this user's nickname");

  const nickname = input.nickname == null ? null : input.nickname.trim() || null;
  if (nickname !== null) {
    if (nickname.length > 32 || /\p{Cc}/u.test(nickname)) throw new HttpError(400, 'nickname: must be 1-32 characters');
    await screenBlocklist(c.env, nickname); // throws 400 with the generic blocked message; never echoes the match
  }
  nicknameRateLimit(me);

  const subject = targetId === me ? null : await first<{ display_name: string }>(db, 'SELECT display_name FROM users WHERE id = ?', targetId);
  const actorName = user.display_name ?? 'Someone';
  const who = targetId === me ? 'their own' : `${subject?.display_name ?? 'someone'}'s`;
  const text = nickname === null ? `${actorName} cleared ${who} nickname` : `${actorName} set ${who} nickname to "${nickname}"`;
  const t = now();
  await batch(db, [
    stmt(db, 'UPDATE conversation_members SET nickname = ? WHERE conversation_id = ? AND user_id = ?', nickname, convId, targetId),
    stmt(db, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')", convId, me, text, t),
    stmt(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId),
  ]);
  const mid = (await first<{ id: number }>(db, "SELECT MAX(id) AS id FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = 'system'", convId, me))?.id;
  const presence = await online(c);
  const memberIds = await conversationMemberIds(c.env, convId);
  if (mid) {
    later(c, (async () => {
      const row = await first<any>(db, 'SELECT * FROM messages WHERE id = ?', mid);
      if (!row) return;
      const viewers = await all<{ id: number; role: string }>(db,
        'SELECT u.id AS id, u.role AS role FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?', convId);
      await emitToUsers(c.env, viewers.map((v) => v.id), 'message:new', null, await serializeMessageForViewers(c.env, row, viewers, presence));
    })());
  }
  await emitConv(c, convId, 'conversation:updated', memberIds);
  return c.json({ conversation: await serializeConversation(c.env, convId, me, presence) });
});

// --- read receipt ---
r.post('/:id/read', async (c) => {
  const me = c.get('user').id;
  const input = await body(c, readSchema);
  const convId = parseId(c.req.param('id'));
  await requireMember(c, convId);
  const messageId = input.messageId;
  if (messageId > 0) {
    const m = await first<{ conversation_id: number }>(c.env.DB, 'SELECT conversation_id FROM messages WHERE id = ?', messageId);
    if (!m || m.conversation_id !== convId) throw new HttpError(400, 'messageId: not in this conversation');
  }
  // Reading implies delivery.
  await run(c.env.DB, 'UPDATE conversation_members SET last_read_message_id = MAX(last_read_message_id, ?), last_delivered_message_id = MAX(last_delivered_message_id, ?) WHERE conversation_id = ? AND user_id = ? AND (last_read_message_id < ? OR last_delivered_message_id < ?)',
    messageId, messageId, convId, me, messageId, messageId); // no write when nothing moves
  const stored = (await first<{ last_read_message_id: number }>(c.env.DB,
    'SELECT last_read_message_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, me))?.last_read_message_id ?? 0;
  const payload = { conversationId: convId, userId: me, messageId: stored };
  // Read receipts off: store the read but don't broadcast it; still sync the reader's own tabs.
  if (c.get('user').read_receipts === 0) later(c, emitToUsers(c.env, [me], 'conversation:read', payload));
  else later(c, emitToConversation(c.env, convId, 'conversation:read', payload));
  return c.body(null, 204);
});

// --- mark as unread (self only): the newest message from someone else counts as unread again. Never told to others. ---
r.post('/:id/unread', async (c) => {
  const me = c.get('user').id;
  const convId = parseId(c.req.param('id'));
  await requireMember(c, convId);
  await run(c.env.DB, `UPDATE conversation_members SET last_read_message_id = MIN(last_read_message_id, COALESCE((SELECT m.id - 1 FROM messages m
      WHERE m.conversation_id = ? AND m.user_id != ? AND m.deleted_at IS NULL AND m.kind = 'user' ORDER BY m.id DESC LIMIT 1), last_read_message_id))
    WHERE conversation_id = ? AND user_id = ?`, convId, me, convId, me);
  await emitConv(c, convId, 'conversation:updated', [me]);
  return c.json({ conversation: await serializeConversation(c.env, convId, me, await online(c)) });
});

// --- mute (self only). muted is kept in step with notify: mute = 'none'; unmute turns 'none' back into 'all'. ---
r.patch('/:id/mute', async (c) => {
  const me = c.get('user').id;
  const input = await body(c, muteSchema);
  const convId = parseId(c.req.param('id'));
  await requireMember(c, convId);
  const m = input.muted ? 1 : 0;
  await run(c.env.DB, `UPDATE conversation_members SET muted = ?,
      notify = CASE WHEN ? = 1 THEN 'none' WHEN notify = 'none' THEN 'all' ELSE notify END
    WHERE conversation_id = ? AND user_id = ?`, m, m, convId, me);
  return c.body(null, 204);
});

// --- media: images / files (attachments) or links (http(s) URLs in bodies), newest first ---
r.get('/:id/media', async (c) => {
  const { kind, before, limit } = query(c, mediaQuery);
  const convId = parseId(c.req.param('id'));
  const me = c.get('user');
  await requireMember(c, convId);
  const db = c.env.DB;
  const admin = isStaff(me.role) ? 1 : 0;
  // Hidden messages are visible to their author and to site admins only.
  const visible = '(hidden_at IS NULL OR user_id = ? OR ? = 1)';
  const cursor = before ?? null;
  let rows: any[];
  if (kind === 'links') {
    rows = await all<any>(db, `SELECT id, user_id, body, created_at FROM messages
      WHERE conversation_id = ? AND deleted_at IS NULL AND body LIKE '%http%' AND ${visible} AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ?`, convId, me.id, admin, cursor, cursor, limit + 1);
  } else {
    const typeFilter = kind === 'images' ? "attachment_type LIKE 'image/%'" : "(attachment_type IS NULL OR attachment_type NOT LIKE 'image/%')";
    rows = await all<any>(db, `SELECT id, user_id, attachment_url, attachment_name, attachment_type, created_at FROM messages
      WHERE conversation_id = ? AND deleted_at IS NULL AND attachment_url IS NOT NULL AND ${typeFilter} AND ${visible} AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ?`, convId, me.id, admin, cursor, cursor, limit + 1);
  }
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const authorIds = [...new Set(page.map((m) => m.user_id).filter((x) => x != null))];
  const authors = authorIds.length ? await all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(authorIds)) : [];
  const on = await online(c);
  const authorMap = new Map(authors.map((u) => [u.id, toPublicUser(u, on)]));
  const items = page.flatMap((m): any[] => {
    const author = authorMap.get(m.user_id) ?? toPublicUser(null, on);
    if (kind === 'links') {
      const urls = [...new Set(String(m.body).match(URL_RE) ?? [])].map((u) => u.replace(/[.,;:!?)\]]+$/, ''));
      return [...new Set(urls)].map((url) => ({ messageId: m.id, attachment: null, url, createdAt: m.created_at, author }));
    }
    return [{
      messageId: m.id,
      attachment: { url: m.attachment_url, name: m.attachment_name, type: m.attachment_type },
      createdAt: m.created_at, author,
    }];
  });
  return c.json({ items, hasMore });
});

export default r;
