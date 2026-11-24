// Port of server/src/routes/conversations.js. Mounted at /api/conversations.
// Realtime: no rooms. Membership is read from D1 at emit time; per-viewer conversation payloads come from
// perMemberConversations; all fan-out runs after the response via later().
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, batch, first, now, run, stmt } from '../db';
import { assertCanPost, body, query, requireAuth, requireMember, later, online, HttpError, isBlockedBetween, type Ctx } from '../http';
import { perMemberConversations, serializeConversation, serializeConversations, serializeMessages } from '../serialize';
import { conversationMemberIds, emitToConversation, emitToUsers } from '../hub';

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
const insertMembersSql = "INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) SELECT ?, value, 'member', ? FROM json_each(?)";
const findDmSql = `SELECT c.id FROM conversations c
  JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
  JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
  WHERE c.type = 'dm' AND (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) = 2
  ORDER BY c.id LIMIT 1`;

/** Ids of the users in `ids` that exist (one query, JSON list instead of an IN list of bound params). */
async function existingUserIds(c: Ctx, ids: number[]) {
  const rows = await all<{ id: number }>(c.env.DB, 'SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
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
    memberIds: z.array(posId).min(1).max(200),
    topic: z.string().trim().max(280).optional(),
  }),
]);
const patchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  topic: z.string().trim().max(280).optional(),
});
const addMembersSchema = z.object({ userIds: z.array(posId).min(1).max(200) });
const readSchema = z.object({ messageId: z.coerce.number().int().min(0) });
const muteSchema = z.object({ muted: z.boolean() });

/** GET /search/messages. Exported so messages.ts can hand the search URL (which its :id route also matches) to it. */
export async function searchMessagesHandler(c: Ctx) {
  const { q } = query(c, searchQuery);
  const tokens = String(q)
    .replace(/"/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 20);
  if (tokens.length === 0) return c.json({ results: [] });
  const match = tokens.map((t) => `"${t}"*`).join(' ');
  const rows = await all<any>(c.env.DB, `SELECT m.* FROM messages_fts
      JOIN messages m ON m.id = messages_fts.rowid
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
      WHERE messages_fts MATCH ? AND m.deleted_at IS NULL
      ORDER BY m.id DESC LIMIT 50`, c.get('user').id, match);
  return c.json({ results: await serializeMessages(c.env, rows, null, await online(c)) });
}
r.get('/search/messages', searchMessagesHandler);

// --- list ---
r.get('/', async (c) => {
  const me = c.get('user').id;
  const mine = await all<{ conversation_id: number }>(c.env.DB, 'SELECT conversation_id FROM conversation_members WHERE user_id = ?', me);
  const conversations = (await serializeConversations(c.env, mine.map((x) => x.conversation_id), me, await online(c)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return c.json({ conversations });
});

// --- create ---
r.post('/', async (c) => {
  const user = c.get('user');
  const me = user.id;
  const input = await body(c, createSchema);
  const t = now();
  const db = c.env.DB;

  assertCanPost(user);
  if (input.type === 'dm') {
    if (input.userId === me) throw new HttpError(400, 'Cannot direct message yourself');
    if (!(await first(db, 'SELECT id FROM users WHERE id = ?', input.userId))) throw new HttpError(404, 'User not found');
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
  if (others.length === 0) throw new HttpError(400, 'memberIds: add at least one other member');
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

// --- rename / topic (group, owner/admin) ---
r.patch('/:id', async (c) => {
  const me = c.get('user').id;
  const input = await body(c, patchSchema);
  const convId = parseId(c.req.param('id'));
  const { conv, member } = await requireMember(c, convId);
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can be edited');
  if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');
  const { name, topic } = input;
  const stmts: D1PreparedStatement[] = [];
  if (name !== undefined) stmts.push(stmt(c.env.DB, 'UPDATE conversations SET name = ? WHERE id = ?', name, convId));
  if (topic !== undefined) stmts.push(stmt(c.env.DB, 'UPDATE conversations SET topic = ? WHERE id = ?', topic, convId));
  stmts.push(stmt(c.env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', now(), convId));
  await batch(c.env.DB, stmts);
  await emitConv(c, convId, 'conversation:updated', await conversationMemberIds(c.env, convId));
  return c.json({ conversation: await serializeConversation(c.env, convId, me, await online(c)) });
});

// --- add members (group, owner/admin) ---
r.post('/:id/members', async (c) => {
  const me = c.get('user').id;
  const input = await body(c, addMembersSchema);
  const convId = parseId(c.req.param('id'));
  const { conv, member } = await requireMember(c, convId);
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can have members added');
  if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');

  const ids = [...new Set(input.userIds)];
  const existing = await existingUserIds(c, ids);
  for (const uid of ids) {
    if (!existing.has(uid)) throw new HttpError(400, `userIds: user ${uid} does not exist`);
  }
  const before = await conversationMemberIds(c.env, convId);
  const beforeSet = new Set(before);
  const added = ids.filter((id) => !beforeSet.has(id));
  if (added.length > 0) {
    const t = now();
    await batch(c.env.DB, [
      stmt(c.env.DB, insertMembersSql, convId, t, JSON.stringify(added)),
      stmt(c.env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId),
    ]);
    await emitConv(c, convId, 'conversation:new', added);
    await emitConv(c, convId, 'conversation:updated', before);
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
    stmts.push(stmt(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', now(), convId));
    await batch(db, stmts);
  }

  later(c, emitToUsers(c.env, [targetId], 'conversation:removed', { id: convId }));
  if (!deleted) await emitConv(c, convId, 'conversation:updated', remaining.map((x) => x.user_id).filter((id) => id !== targetId));
  return c.body(null, 204);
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
  await run(c.env.DB, 'UPDATE conversation_members SET last_read_message_id = MAX(last_read_message_id, ?), last_delivered_message_id = MAX(last_delivered_message_id, ?) WHERE conversation_id = ? AND user_id = ?',
    messageId, messageId, convId, me);
  const stored = (await first<{ last_read_message_id: number }>(c.env.DB,
    'SELECT last_read_message_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, me))?.last_read_message_id ?? 0;
  const payload = { conversationId: convId, userId: me, messageId: stored };
  // Read receipts off: store the read but don't broadcast it; still sync the reader's own tabs.
  if (c.get('user').read_receipts === 0) later(c, emitToUsers(c.env, [me], 'conversation:read', payload));
  else later(c, emitToConversation(c.env, convId, 'conversation:read', payload));
  return c.body(null, 204);
});

// --- mute (self only) ---
r.patch('/:id/mute', async (c) => {
  const me = c.get('user').id;
  const input = await body(c, muteSchema);
  const convId = parseId(c.req.param('id'));
  await requireMember(c, convId);
  await run(c.env.DB, 'UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?', input.muted ? 1 : 0, convId, me);
  return c.body(null, 204);
});

export default r;
