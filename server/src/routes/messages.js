import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import { requireAuth, requireMember, validate, HttpError, assertCanPost, isBlockedBetween } from '../middleware.js';
import { serializeMessage, serializeMessageRow } from '../serialize.js';
import { emitToConversation } from '../socket.js';
import { getSetting } from '../settings.js';
import { isModerationActive, classifyText, flagMessage, moderateMessage } from '../moderation.js';

// Optional module from the features sprint. Loaded dynamically so this router works without it.
let mentions = null;
import('../mentions.js').then((m) => { mentions = m; }).catch(() => {});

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

const insertMsg = db.prepare(`INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, moderation_status)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const findMsg = db.prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?');
const replyTarget = db.prepare('SELECT conversation_id FROM messages WHERE id = ?');
const findReaction = db.prepare('SELECT 1 AS hit FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?');
const insertReaction = db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)');
const deleteReaction = db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?');
const hiddenAt = db.prepare('SELECT hidden_at FROM messages WHERE id = ?');
const otherDmMember = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ? LIMIT 1');
const existingReport = db.prepare("SELECT 1 FROM moderation_flags WHERE message_id = ? AND reporter_id = ? AND source = 'report'");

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
const isHidden = (messageId) => hiddenAt.get(messageId)?.hidden_at != null;

// 'block' = classify before delivery, 'async' = deliver then classify, null = moderation not applied.
function moderationPlan(body) {
  if (!isModerationActive() || !body) return null;
  return getSetting('moderation_mode') === 'block' ? 'block' : 'async';
}
// Block mode: a failed check fails open, so the message is delivered with status 'error'.
async function screenForBlockMode(body) {
  try {
    return { verdict: await classifyText(body), error: false };
  } catch (err) {
    console.warn(`[moderation] block-mode check failed, delivering message: ${err?.message ?? 'unknown error'}`);
    return { verdict: null, error: true };
  }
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
const reportSchema = z.object({ reason: z.string().trim().max(500).optional() });

// --- list (paginated, ascending in response) ---
router.get('/', validate(listQuery, 'query'), (req, res) => {
  const { convId } = ctx(req);
  const { before, limit } = req.query;
  const rows = before
    ? db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(convId, before, limit + 1)
    : db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(convId, limit + 1);
  const hasMore = rows.length > limit;
  const messages = rows.slice(0, limit).reverse().map((r) => serializeMessageRow(r, req.user));
  res.json({ messages, hasMore });
});

// --- create ---
router.post('/', validate(postSchema), async (req, res) => {
  assertCanPost(req.user);
  const { convId, conv } = ctx(req);
  const me = req.user.id;
  const { body, replyToId, attachment } = req.body;
  if (!body && !attachment) throw new HttpError(400, 'Message needs a body or an attachment');
  if (conv.type === 'dm') {
    const other = otherDmMember.get(convId, me);
    if (other && isBlockedBetween(me, other.user_id)) throw new HttpError(403, 'You cannot message this user');
  }
  if (replyToId) {
    const target = replyTarget.get(replyToId);
    if (!target || target.conversation_id !== convId) throw new HttpError(400, 'replyToId: not in this conversation');
  }

  const mode = moderationPlan(body);
  let screen = null;
  let status = mode ? 'pending' : null;
  if (mode === 'block') {
    screen = await screenForBlockMode(body);
    status = screen.error ? 'error' : 'clean';
  }

  const t = now();
  const id = tx(() => {
    const info = insertMsg.run(
      convId, me, body, replyToId ?? null,
      attachment?.url ?? null, attachment?.name ?? null, attachment?.type ?? null, t, status,
    );
    const mid = Number(info.lastInsertRowid);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, convId);
    db.prepare('UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?').run(mid, convId, me);
    // A new message un-archives the chat for everyone else.
    db.prepare('UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND user_id != ?').run(convId, me);
    return mid;
  });

  const v = screen?.verdict;
  if (v?.violation) {
    flagMessage({
      messageId: id, userId: me, conversationId: convId, body, categories: v.categories, severity: v.severity,
      reason: v.reason, source: 'ai', model: getSetting('moderation_model'), silent: true,
    });
  }

  const hidden = isHidden(id);
  const io = req.app.get('io');
  const ids = mentions?.saveMentions?.(id, convId, body) ?? [];
  emitMessage(req, convId, 'message:new', serializeMessage(id, null));
  if (!hidden && ids.length && io) mentions?.emitMentions?.(io, id, convId, me, ids);
  if (mode === 'async') void moderateMessage(id);

  res.status(201).json({ message: serializeMessage(id, req.user) });
});

// --- edit (author only) ---
router.patch('/:messageId', validate(editSchema), async (req, res) => {
  assertCanPost(req.user);
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  if (row.user_id !== req.user.id) throw new HttpError(403, 'Only the author can edit this message');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  const { body } = req.body;

  const mode = moderationPlan(body);
  let screen = null;
  let status = mode ? 'pending' : null;
  if (mode === 'block') {
    screen = await screenForBlockMode(body);
    status = screen.error ? 'error' : 'clean';
  }

  db.prepare('UPDATE messages SET body = ?, edited_at = ?, moderation_status = COALESCE(?, moderation_status) WHERE id = ?')
    .run(body, now(), status, mid);
  const v = screen?.verdict;
  if (v?.violation) {
    flagMessage({
      messageId: mid, userId: req.user.id, conversationId: convId, body, categories: v.categories, severity: v.severity,
      reason: v.reason, source: 'ai', model: getSetting('moderation_model'), silent: true,
    });
  }

  mentions?.saveMentions?.(mid, convId, body);
  emitMessage(req, convId, 'message:updated', serializeMessage(mid, null));
  if (mode === 'async') void moderateMessage(mid);

  res.json({ message: serializeMessage(mid, req.user) });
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
    emitMessage(req, convId, 'message:updated', serializeMessage(mid, null));
  }
  res.status(204).end();
});

// --- reactions (toggle) ---
router.post('/:messageId/reactions', validate(reactionSchema), (req, res) => {
  assertCanPost(req.user);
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
  emitMessage(req, convId, 'message:updated', serializeMessage(mid, null));
  res.json({ message: serializeMessage(mid, req.user) });
});

// --- report (member; not own message). Records a flag for admins; does not hide or strike. ---
router.post('/:messageId/report', validate(reportSchema), (req, res) => {
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  const me = req.user.id;
  if (row.user_id === me) throw new HttpError(400, 'You cannot report your own message');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  if (existingReport.get(mid, me)) return res.json({ ok: true });
  flagMessage({
    messageId: mid, userId: row.user_id, conversationId: convId, body: row.body, categories: ['reported'],
    severity: 'medium', reason: req.body.reason ?? '', source: 'report', reporterId: me,
  });
  res.status(201).json({ ok: true });
});

export default router;
