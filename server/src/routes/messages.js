import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import { requireAuth, requireMember, validate, HttpError } from '../middleware.js';
import { serializeMessage, serializeMessageRow } from '../serialize.js';
import { emitToConversation } from '../socket.js';

// Mounted at /api/conversations/:id/messages
const router = Router({ mergeParams: true });

// app.js mounts this router before the conversations router, so GET /api/conversations/search/messages
// also matches here with id="search". Hand those requests back to the conversations router.
router.use((req, _res, next) => (req.params.id === 'search' ? next('router') : next()));
router.use(requireAuth);

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

const insertMsg = db.prepare(`INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const findMsg = db.prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?');
const replyTarget = db.prepare('SELECT conversation_id FROM messages WHERE id = ?');
const findReaction = db.prepare('SELECT 1 AS hit FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?');
const insertReaction = db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)');
const deleteReaction = db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?');

// Returns { convId, conv, member } and throws 403/404 via requireMember.
function ctx(req) {
  const convId = parseId(req.params.id);
  const { conv, member } = requireMember(convId, req.user.id);
  return { convId, conv, member };
}
function loadMessage(convId, messageId) {
  const row = findMsg.get(messageId, convId);
  if (!row) throw new HttpError(404, 'Message not found');
  return row;
}
function emitMessage(req, convId, event, message) {
  const io = req.app.get('io');
  if (io) emitToConversation(io, convId, event, message);
}

const listQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const attachmentSchema = z.object({
  url: z.string().regex(/^\/uploads\/[a-f0-9]{32}(\.[a-z0-9]{1,8})?$/, 'attachment.url must be an uploaded file'),
  name: z.string().trim().min(1).max(255),
  type: z.string().max(255),
});
const postSchema = z.object({
  body: z.string().trim().max(4000).default(''),
  replyToId: z.coerce.number().int().positive().nullable().optional(),
  attachment: attachmentSchema.nullable().optional(),
});
const editSchema = z.object({ body: z.string().trim().min(1).max(4000) });
const reactionSchema = z.object({ emoji: z.string().trim().min(1).max(16) });

// --- list (paginated, ascending in response) ---
router.get('/', validate(listQuery, 'query'), (req, res) => {
  const { convId } = ctx(req);
  const { before, limit } = req.query;
  const rows = before
    ? db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(convId, before, limit + 1)
    : db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(convId, limit + 1);
  const hasMore = rows.length > limit;
  const messages = rows.slice(0, limit).reverse().map((r) => serializeMessageRow(r));
  res.json({ messages, hasMore });
});

// --- create ---
router.post('/', validate(postSchema), (req, res) => {
  const { convId } = ctx(req);
  const me = req.user.id;
  const { body, replyToId, attachment } = req.body;
  if (!body && !attachment) throw new HttpError(400, 'Message needs a body or an attachment');
  if (replyToId) {
    const target = replyTarget.get(replyToId);
    if (!target || target.conversation_id !== convId) throw new HttpError(400, 'replyToId: not in this conversation');
  }
  const t = now();
  const id = tx(() => {
    const info = insertMsg.run(
      convId, me, body, replyToId ?? null,
      attachment?.url ?? null, attachment?.name ?? null, attachment?.type ?? null, t,
    );
    const mid = Number(info.lastInsertRowid);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, convId);
    db.prepare('UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?').run(mid, convId, me);
    return mid;
  });
  const message = serializeMessage(id);
  emitMessage(req, convId, 'message:new', message);
  res.status(201).json({ message });
});

// --- edit (author only) ---
router.patch('/:messageId', validate(editSchema), (req, res) => {
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  if (row.user_id !== req.user.id) throw new HttpError(403, 'Only the author can edit this message');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(req.body.body, now(), mid);
  const message = serializeMessage(mid);
  emitMessage(req, convId, 'message:updated', message);
  res.json({ message });
});

// --- delete (soft; author, or owner/admin of a group) ---
router.delete('/:messageId', (req, res) => {
  const { convId, conv, member } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  const isAuthor = row.user_id === req.user.id;
  const isGroupMod = conv.type === 'group' && ['owner', 'admin'].includes(member.role);
  if (!isAuthor && !isGroupMod) throw new HttpError(403, 'Not allowed to delete this message');
  if (row.deleted_at == null) {
    tx(() => {
      db.prepare(`UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL WHERE id = ?`)
        .run(now(), mid);
      db.prepare('DELETE FROM reactions WHERE message_id = ?').run(mid);
    });
    emitMessage(req, convId, 'message:updated', serializeMessage(mid));
  }
  res.status(204).end();
});

// --- reactions (toggle) ---
router.post('/:messageId/reactions', validate(reactionSchema), (req, res) => {
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  if (row.deleted_at != null) throw new HttpError(400, 'Cannot react to a deleted message');
  const me = req.user.id;
  const { emoji } = req.body;
  const exists = findReaction.get(mid, me, emoji);
  tx(() => {
    if (exists) deleteReaction.run(mid, me, emoji);
    else insertReaction.run(mid, me, emoji, now());
  });
  const message = serializeMessage(mid);
  emitMessage(req, convId, 'message:updated', message);
  res.json({ message });
});

export default router;
