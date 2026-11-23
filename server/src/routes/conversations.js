import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import { requireAuth, requireMember, validate, HttpError, isBlockedBetween, assertCanPost } from '../middleware.js';
import { serializeConversation, serializeMessageRow } from '../serialize.js';
import { emitToUser, emitToConversation } from '../socket.js';

const router = Router();
router.use(requireAuth);

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

const getUser = db.prepare('SELECT id FROM users WHERE id = ?');
const insertConv = db.prepare('INSERT INTO conversations (type, name, topic, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
const insertMember = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
const memberRow = db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?');
const memberIdRows = db.prepare('SELECT user_id, role FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id');
const deleteMember = db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?');
const deleteConv = db.prepare('DELETE FROM conversations WHERE id = ?');
const touchConv = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?');
const listMine = db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?');
const findDm = db.prepare(`SELECT c.id FROM conversations c
  JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
  JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
  WHERE c.type = 'dm' AND (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) = 2
  ORDER BY c.id LIMIT 1`);

// --- socket helpers (guarded: io may be undefined in tests) ---
function notifyMembers(req, convId, event, userIds) {
  const io = req.app.get('io');
  if (!io) return;
  for (const uid of userIds) emitToUser(io, uid, event, serializeConversation(convId, uid));
}
function joinRoom(req, userIds, convId) {
  const io = req.app.get('io');
  for (const uid of userIds) io?.in(`user:${uid}`).socketsJoin(`conv:${convId}`);
}
function leaveRoom(req, userId, convId) {
  const io = req.app.get('io');
  io?.in(`user:${userId}`).socketsLeave(`conv:${convId}`);
}
function currentMemberIds(convId) {
  return memberIdRows.all(convId).map((r) => r.user_id);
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

// --- search (must be before /:id) ---
router.get('/search/messages', validate(searchQuery, 'query'), (req, res) => {
  const tokens = String(req.query.q)
    .replace(/"/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 20);
  if (tokens.length === 0) return res.json({ results: [] });
  const match = tokens.map((t) => `"${t}"*`).join(' ');
  const rows = db.prepare(`SELECT m.* FROM messages_fts
      JOIN messages m ON m.id = messages_fts.rowid
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
      WHERE messages_fts MATCH ? AND m.deleted_at IS NULL
      ORDER BY m.id DESC LIMIT 50`).all(req.user.id, match);
  res.json({ results: rows.map((r) => serializeMessageRow(r)) });
});

// --- list ---
router.get('/', (req, res) => {
  const me = req.user.id;
  const conversations = listMine.all(me)
    .map((r) => serializeConversation(r.conversation_id, me))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  res.json({ conversations });
});

// --- create ---
router.post('/', validate(createSchema), (req, res) => {
  const me = req.user.id;
  const body = req.body;
  const t = now();

  assertCanPost(req.user);
  if (body.type === 'dm') {
    if (body.userId === me) throw new HttpError(400, 'Cannot direct message yourself');
    if (!getUser.get(body.userId)) throw new HttpError(404, 'User not found');
    if (isBlockedBetween(me, body.userId)) throw new HttpError(403, 'You cannot message this user');
    const existing = findDm.get(me, body.userId);
    if (existing) return res.status(200).json({ conversation: serializeConversation(existing.id, me) });
    const convId = tx(() => {
      const cid = Number(insertConv.run('dm', null, '', me, t, t).lastInsertRowid);
      insertMember.run(cid, me, 'member', t);
      insertMember.run(cid, body.userId, 'member', t);
      return cid;
    });
    const uids = [me, body.userId];
    joinRoom(req, uids, convId);
    notifyMembers(req, convId, 'conversation:new', uids);
    return res.status(201).json({ conversation: serializeConversation(convId, me) });
  }

  // group
  const others = [...new Set(body.memberIds)].filter((id) => id !== me);
  if (others.length === 0) throw new HttpError(400, 'memberIds: add at least one other member');
  for (const uid of others) {
    if (!getUser.get(uid)) throw new HttpError(400, `memberIds: user ${uid} does not exist`);
  }
  const convId = tx(() => {
    const cid = Number(insertConv.run('group', body.name, body.topic ?? '', me, t, t).lastInsertRowid);
    insertMember.run(cid, me, 'owner', t);
    for (const uid of others) insertMember.run(cid, uid, 'member', t);
    return cid;
  });
  const uids = [me, ...others];
  joinRoom(req, uids, convId);
  notifyMembers(req, convId, 'conversation:new', uids);
  res.status(201).json({ conversation: serializeConversation(convId, me) });
});

// --- get one ---
router.get('/:id', (req, res) => {
  const convId = parseId(req.params.id);
  requireMember(convId, req.user.id);
  res.json({ conversation: serializeConversation(convId, req.user.id) });
});

// --- rename / topic (group, owner/admin) ---
router.patch('/:id', validate(patchSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const { conv, member } = requireMember(convId, me);
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can be edited');
  if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');
  const { name, topic } = req.body;
  tx(() => {
    if (name !== undefined) db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(name, convId);
    if (topic !== undefined) db.prepare('UPDATE conversations SET topic = ? WHERE id = ?').run(topic, convId);
    touchConv.run(now(), convId);
  });
  notifyMembers(req, convId, 'conversation:updated', currentMemberIds(convId));
  res.json({ conversation: serializeConversation(convId, me) });
});

// --- add members (group, owner/admin) ---
router.post('/:id/members', validate(addMembersSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const { conv, member } = requireMember(convId, me);
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can have members added');
  if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');

  const ids = [...new Set(req.body.userIds)];
  for (const uid of ids) {
    if (!getUser.get(uid)) throw new HttpError(400, `userIds: user ${uid} does not exist`);
  }
  const before = new Set(currentMemberIds(convId));
  const added = ids.filter((id) => !before.has(id));
  if (added.length > 0) {
    const t = now();
    tx(() => {
      for (const uid of added) insertMember.run(convId, uid, 'member', t);
      touchConv.run(t, convId);
    });
    joinRoom(req, added, convId);
    notifyMembers(req, convId, 'conversation:new', added);
    notifyMembers(req, convId, 'conversation:updated', [...before]);
  }
  res.json({ conversation: serializeConversation(convId, me) });
});

// --- remove member / leave ---
router.delete('/:id/members/:userId', (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const targetId = parseId(req.params.userId);
  const { conv, member } = requireMember(convId, me);

  if (targetId !== me) {
    if (conv.type !== 'group') throw new HttpError(400, 'Cannot remove others from a direct message');
    if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');
  }

  const result = tx(() => {
    const target = memberRow.get(convId, targetId);
    if (!target) throw new HttpError(404, 'Member not found');
    if (targetId !== me && member.role === 'admin' && ['owner', 'admin'].includes(target.role)) {
      throw new HttpError(403, 'Admins cannot remove owners or admins');
    }
    deleteMember.run(convId, targetId);
    const remaining = memberIdRows.all(convId);
    if (remaining.length === 0) {
      deleteConv.run(convId);
      return { deleted: true, remaining: [] };
    }
    if (target.role === 'owner' && !remaining.some((r) => r.role === 'owner')) {
      db.prepare("UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?")
        .run(convId, remaining[0].user_id);
    }
    touchConv.run(now(), convId);
    return { deleted: false, remaining: remaining.map((r) => r.user_id) };
  });

  const io = req.app.get('io');
  if (io) emitToUser(io, targetId, 'conversation:removed', { id: convId });
  leaveRoom(req, targetId, convId);
  if (!result.deleted) notifyMembers(req, convId, 'conversation:updated', result.remaining.filter((id) => id !== targetId));
  res.status(204).end();
});

// --- read receipt ---
router.post('/:id/read', validate(readSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  requireMember(convId, me);
  const messageId = req.body.messageId;
  if (messageId > 0) {
    const m = db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(messageId);
    if (!m || m.conversation_id !== convId) throw new HttpError(400, 'messageId: not in this conversation');
  }
  // Reading implies delivery.
  db.prepare('UPDATE conversation_members SET last_read_message_id = MAX(last_read_message_id, ?), last_delivered_message_id = MAX(last_delivered_message_id, ?) WHERE conversation_id = ? AND user_id = ?')
    .run(messageId, messageId, convId, me);
  const stored = memberRow.get(convId, me).last_read_message_id;
  const io = req.app.get('io');
  if (io) {
    // Read receipts off: store the read but don't broadcast it; still sync the reader's own tabs.
    const sender = db.prepare('SELECT read_receipts FROM users WHERE id = ?').get(me);
    if (sender?.read_receipts === 0) emitToUser(io, me, 'conversation:read', { conversationId: convId, userId: me, messageId: stored });
    else emitToConversation(io, convId, 'conversation:read', { conversationId: convId, userId: me, messageId: stored });
  }
  res.status(204).end();
});

// --- mute (self only) ---
router.patch('/:id/mute', validate(muteSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  requireMember(convId, me);
  db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?')
    .run(req.body.muted ? 1 : 0, convId, me);
  res.status(204).end();
});

export default router;
