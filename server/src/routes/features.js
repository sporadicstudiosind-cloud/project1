import { Router } from 'express';
import { notifyNewMessage } from '../push.js';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import {
  requireAuth, requireMember, validate, HttpError, assertCanPost, isBlockedBetween,
} from '../middleware.js';
import { serializeConversation, serializeMessage, serializeMessageRow, toPublicUser } from '../serialize.js';
import { isSiteAdmin } from '../permissions.js';
import { emitToUser, emitToConversation, emitToSpectators } from '../socket.js';
import { saveMentions, emitMentions } from '../mentions.js';
import { screenForBlocklist, recordBlocklistFlag } from '../blocklist.js';

// Mounted at the app root (paths are complete). Auth is applied per route, never via router.use,
// so unrelated requests falling through this router are not rejected here.
const router = Router();

const MAX_PINNED = 3;

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}
const io = (req) => req.app.get('io');
const posId = z.coerce.number().int().positive();

// --- prepared statements ---
const findMsg = db.prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?');
const findMsgById = db.prepare('SELECT * FROM messages WHERE id = ?');
const convById = db.prepare('SELECT * FROM conversations WHERE id = ?');
const memberIds = db.prepare('SELECT user_id, role FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id');
const viewersOf = db.prepare(`SELECT u.id AS id, u.role AS role FROM conversation_members cm
  JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`);
const touchConv = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?');
const setLastRead = db.prepare('UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?');
const insertMsg = db.prepare(`INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind)
  VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'user')`);
const insertPoll = db.prepare('INSERT INTO polls (message_id, question, multiple, anonymous, quiz_correct, quiz_explanation) VALUES (?, ?, ?, ?, ?, ?)');
const myPollVoteCount = db.prepare(`SELECT COUNT(*) AS n FROM poll_votes WHERE user_id = ? AND option_id IN (
  SELECT id FROM poll_options WHERE message_id = ?)`);
const insertOption = db.prepare('INSERT INTO poll_options (message_id, text, position) VALUES (?, ?, ?)');
const pollOptions = db.prepare('SELECT * FROM poll_options WHERE message_id = ? ORDER BY position');
const pollRow = db.prepare('SELECT * FROM polls WHERE message_id = ?');
const setClosed = db.prepare('UPDATE polls SET closed_at = ? WHERE message_id = ?');
const deleteMyVotes = db.prepare(`DELETE FROM poll_votes WHERE user_id = ? AND option_id IN (
  SELECT id FROM poll_options WHERE message_id = ?)`);
const insertVote = db.prepare('INSERT OR IGNORE INTO poll_votes (option_id, user_id, created_at) VALUES (?, ?, ?)');
const pinnedOthers = db.prepare(`SELECT id FROM messages WHERE conversation_id = ? AND pinned_at IS NOT NULL
  AND deleted_at IS NULL AND id != ? ORDER BY pinned_at ASC, id ASC`);
const setPin = db.prepare('UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE id = ?');
const clearPin = db.prepare('UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = ?');
const dmOtherMembers = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?');
const unarchiveOthers = db.prepare('UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND user_id != ? AND conversation_id NOT IN (SELECT id FROM conversations WHERE global_kind = \'general\')');

/** Fire-and-forget AI moderation; never blocks or fails the request. */
function scheduleModeration(messageId) {
  import('../moderation.js').then((m) => m.moderateMessage?.(messageId)).catch(() => {});
}

/** Sends message:updated / message:new to each conversation member, serialized for that member (poll `mine`, moderation). */
function emitMessageToMembers(req, convId, event, messageId) {
  const i = io(req);
  if (!i) return;
  const row = findMsgById.get(messageId);
  if (!row) return;
  for (const viewer of viewersOf.all(convId)) {
    emitToUser(i, viewer.id, event, serializeMessageRow(row, viewer));
  }
  emitToSpectators(i, convId, event, (viewer) => serializeMessageRow(row, viewer)); // ---- spectate ----
}

/** Sends viewer-specific conversation:updated to each member. */
function emitConversationToMembers(req, convId) {
  const i = io(req);
  if (!i) return;
  for (const m of memberIds.all(convId)) {
    emitToUser(i, m.user_id, 'conversation:updated', serializeConversation(convId, m.user_id));
  }
}

/** DMs: either side having blocked the other prevents sending. */
function assertNotBlockedInDm(conv, me) {
  if (conv.type !== 'dm') return;
  for (const o of dmOtherMembers.all(conv.id, me)) {
    if (isBlockedBetween(me, o.user_id)) throw new HttpError(403, 'You cannot message this user');
  }
}

// ============================================================ PINS
const pinSchema = z.object({ pinned: z.boolean() });

router.post('/api/conversations/:id/messages/:messageId/pin', requireAuth, validate(pinSchema), (req, res) => {
  const convId = parseId(req.params.id);
  const mid = parseId(req.params.messageId);
  const me = req.user.id;
  const { conv, member } = requireMember(convId, me);
  if (conv.type === 'group' && !['owner', 'admin'].includes(member.role)) {
    throw new HttpError(403, 'Owner or admin only');
  }
  const row = findMsg.get(mid, convId);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at != null) throw new HttpError(400, 'Cannot pin a deleted message');

  const changed = [];
  tx(() => {
    if (req.body.pinned) {
      if (row.pinned_at != null) return;
      const others = pinnedOthers.all(convId, mid).map((r) => r.id);
      // The new pin takes one slot, so evict the oldest pins beyond MAX_PINNED - 1 others.
      const evict = others.length - (MAX_PINNED - 1);
      for (let k = 0; k < evict; k++) {
        clearPin.run(others[k]);
        changed.push(others[k]);
      }
      setPin.run(now(), me, mid);
      changed.push(mid);
    } else if (row.pinned_at != null) {
      clearPin.run(mid);
      changed.push(mid);
    }
  });

  if (changed.length > 0) {
    // Per-viewer copies: a room broadcast (no viewer) would reset each member's star, poll vote and quiz state.
    for (const id of changed) emitMessageToMembers(req, convId, 'message:updated', id);
    emitConversationToMembers(req, convId);
  }
  res.json({ message: serializeMessage(mid, req.user) });
});

// ============================================================ POLLS
const pollSchema = z.object({
  question: z.string().trim().min(1).max(200),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(10),
  multiple: z.boolean().optional().default(false),
  anonymous: z.boolean().optional().default(false),
  // ---- emoji ---- quiz mode: single choice, one vote, correct answer hidden until the viewer has voted
  quiz: z.object({
    correctOptionIndex: z.number().int().min(0),
    explanation: z.string().trim().max(200).optional(),
  }).optional(),
}).superRefine((v, ctx) => {
  if (v.quiz) {
    if (v.multiple) ctx.addIssue({ code: 'custom', path: ['multiple'], message: 'quiz polls are single-choice' });
    if (v.quiz.correctOptionIndex >= v.options.length) ctx.addIssue({ code: 'custom', path: ['quiz', 'correctOptionIndex'], message: 'must be one of the options' });
  }
  const seen = new Set();
  v.options.forEach((o, idx) => {
    const key = o.toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['options', idx], message: 'options must be unique' });
    seen.add(key);
  });
});

router.post('/api/conversations/:id/polls', requireAuth, validate(pollSchema), (req, res) => {
  assertCanPost(req.user);
  const convId = parseId(req.params.id);
  const me = req.user.id;
  const { conv } = requireMember(convId, me);
  assertNotBlockedInDm(conv, me);
  const { question, options, multiple, anonymous, quiz } = req.body;
  const flagHits = screenForBlocklist([question, ...options].join('\n'));

  const t = now();
  const mid = tx(() => {
    const info = insertMsg.run(convId, me, question, null, null, null, t, null);
    const id = Number(info.lastInsertRowid);
    insertPoll.run(id, question, multiple ? 1 : 0, anonymous ? 1 : 0, quiz ? quiz.correctOptionIndex : null, quiz?.explanation || null);
    options.forEach((text, position) => insertOption.run(id, text, position));
    touchConv.run(t, convId);
    setLastRead.run(id, convId, me);
    return id;
  });

  recordBlocklistFlag({ flagHits, messageId: mid, userId: me, conversationId: convId, body: question });
  emitMessageToMembers(req, convId, 'message:new', mid);
  emitMentions(io(req), mid, convId, me, saveMentions(mid, convId, question));
  scheduleModeration(mid);
  void notifyNewMessage(mid, { origin: `${req.protocol}://${req.get('host')}` });
  res.status(201).json({ message: serializeMessage(mid, req.user) });
});

/** Loads a poll message and checks the caller is a member of its conversation. */
function loadPollForMember(req) {
  const mid = parseId(req.params.messageId);
  const row = findMsgById.get(mid);
  if (!row) throw new HttpError(404, 'Poll not found');
  const poll = pollRow.get(mid);
  if (!poll) throw new HttpError(404, 'Poll not found');
  const { member } = requireMember(row.conversation_id, req.user.id);
  return { mid, row, poll, member };
}

const voteSchema = z.object({
  optionIds: z.array(posId).max(10),
});

router.post('/api/polls/:messageId/vote', requireAuth, validate(voteSchema), (req, res) => {
  assertCanPost(req.user);
  const { mid, row, poll } = loadPollForMember(req);
  if (row.deleted_at != null) throw new HttpError(400, 'Poll was deleted');
  if (poll.closed_at != null) throw new HttpError(400, 'Poll is closed');

  const ids = [...new Set(req.body.optionIds)];
  const valid = new Set(pollOptions.all(mid).map((o) => o.id));
  for (const id of ids) {
    if (!valid.has(id)) throw new HttpError(400, 'optionIds: option does not belong to this poll');
  }
  if (poll.quiz_correct != null && myPollVoteCount.get(req.user.id, mid).n > 0) {
    throw new HttpError(409, 'Quiz votes cannot be changed');
  }
  if (!poll.multiple && ids.length !== 1) {
    throw new HttpError(400, 'optionIds: a single-choice poll needs exactly one option');
  }

  const t = now();
  tx(() => {
    deleteMyVotes.run(req.user.id, mid);
    for (const id of ids) insertVote.run(id, req.user.id, t);
  });

  emitMessageToMembers(req, row.conversation_id, 'message:updated', mid);
  res.json({ message: serializeMessage(mid, req.user) });
});

router.post('/api/polls/:messageId/close', requireAuth, (req, res) => {
  const { mid, row, poll, member } = loadPollForMember(req);
  if (row.deleted_at != null) throw new HttpError(400, 'Poll was deleted');
  const conv = convById.get(row.conversation_id);
  const isCreator = row.user_id === req.user.id;
  const isGroupMod = conv.type === 'group' && ['owner', 'admin'].includes(member.role);
  if (!isCreator && !isGroupMod) {
    throw new HttpError(403, 'Only the poll creator or a group owner/admin can close this poll');
  }

  if (poll.closed_at == null) {
    setClosed.run(now(), mid);
    emitMessageToMembers(req, row.conversation_id, 'message:updated', mid);
  }
  res.json({ message: serializeMessage(mid, req.user) });
});

// ============================================================ FORWARD
const forwardSchema = z.object({
  conversationIds: z.array(posId).min(1).max(10),
}).superRefine((v, ctx) => {
  if (new Set(v.conversationIds).size !== v.conversationIds.length) {
    ctx.addIssue({ code: 'custom', path: ['conversationIds'], message: 'conversationIds must be unique' });
  }
});

router.post('/api/messages/:messageId/forward', requireAuth, validate(forwardSchema), (req, res) => {
  assertCanPost(req.user);
  const mid = parseId(req.params.messageId);
  const me = req.user.id;
  const src = findMsgById.get(mid);
  if (!src) throw new HttpError(404, 'Message not found');
  requireMember(src.conversation_id, me);
  if (src.deleted_at != null || src.hidden_at != null) throw new HttpError(400, 'This message cannot be forwarded');

  // Validate every target before writing anything.
  const targets = req.body.conversationIds.map((cid) => {
    const { conv } = requireMember(cid, me);
    assertNotBlockedInDm(conv, me);
    return conv;
  });

  const forwardedFrom = src.forwarded_from_id ?? src.id;
  const srcPoll = pollRow.get(mid);
  const srcOptions = srcPoll ? pollOptions.all(mid) : [];

  const created = tx(() => {
    const out = [];
    for (const conv of targets) {
      const t = now();
      const info = insertMsg.run(
        conv.id, me, src.body, src.attachment_url, src.attachment_name, src.attachment_type, t, forwardedFrom,
      );
      const newId = Number(info.lastInsertRowid);
      if (srcPoll) {
        insertPoll.run(newId, srcPoll.question, srcPoll.multiple, srcPoll.anonymous, srcPoll.quiz_correct, srcPoll.quiz_explanation);
        srcOptions.forEach((o, position) => insertOption.run(newId, o.text, position));
      }
      touchConv.run(t, conv.id);
      setLastRead.run(newId, conv.id, me);
      unarchiveOthers.run(conv.id, me);
      out.push({ convId: conv.id, id: newId });
    }
    return out;
  });

  const i = io(req);
  for (const c of created) {
    if (i) emitToConversation(i, c.convId, 'message:new', serializeMessage(c.id));
    scheduleModeration(c.id);
    void notifyNewMessage(c.id, { origin: `${req.protocol}://${req.get('host')}` });
  }
  res.status(201).json({ messages: created.map((c) => serializeMessage(c.id, req.user)) });
});

// ============================================================ BLOCKS
const listBlocks = db.prepare(`SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id
  WHERE b.blocker_id = ? ORDER BY b.created_at DESC, u.id`);
const userExists = db.prepare('SELECT id FROM users WHERE id = ?');
const insertBlock = db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)');
const deleteBlock = db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?');

router.get('/api/blocks', requireAuth, (req, res) => {
  res.json({ users: listBlocks.all(req.user.id).map((u) => toPublicUser(u)) });
});

router.post('/api/blocks/:userId', requireAuth, (req, res) => {
  const target = parseId(req.params.userId);
  const me = req.user.id;
  if (target === me) throw new HttpError(400, 'You cannot block yourself');
  if (!userExists.get(target)) throw new HttpError(404, 'User not found');
  insertBlock.run(me, target, now());
  res.status(204).end();
});

router.delete('/api/blocks/:userId', requireAuth, (req, res) => {
  const target = parseId(req.params.userId);
  deleteBlock.run(req.user.id, target);
  res.status(204).end();
});

// ============================================================ STARS (per-viewer bookmarks)
const starSchema = z.object({ starred: z.boolean() });
const insertStar = db.prepare('INSERT OR IGNORE INTO stars (user_id, message_id, created_at) VALUES (?, ?, ?)');
const deleteStar = db.prepare('DELETE FROM stars WHERE user_id = ? AND message_id = ?');
const starsQuery = z.object({
  before: posId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

router.post('/api/messages/:messageId/star', requireAuth, validate(starSchema), (req, res) => {
  const mid = parseId(req.params.messageId);
  const me = req.user.id;
  const row = findMsgById.get(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  requireMember(row.conversation_id, me);
  if (req.body.starred) {
    if (row.deleted_at != null) throw new HttpError(400, 'Cannot star a deleted message');
    insertStar.run(me, mid, now());
  } else {
    deleteStar.run(me, mid);
  }
  // Sync the caller's other tabs; other members never see someone else's stars.
  const i = io(req);
  if (i) emitToUser(i, me, 'message:updated', serializeMessageRow(row, req.user));
  res.status(204).end();
});

// Starred messages, newest first. `before` is a message id (exclusive). Only conversations I'm still in.
router.get('/api/stars', requireAuth, validate(starsQuery, 'query'), (req, res) => {
  const me = req.user.id;
  const { before, limit } = req.query;
  const siteAdmin = isSiteAdmin(req.user);
  const params = [me, me];
  if (!siteAdmin) params.push(me);
  if (before) params.push(before);
  params.push(limit + 1);
  const rows = db.prepare(`SELECT m.* FROM stars s
    JOIN messages m ON m.id = s.message_id
    JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
    WHERE s.user_id = ? AND m.deleted_at IS NULL${siteAdmin ? '' : ' AND (m.hidden_at IS NULL OR m.user_id = ?)'}${before ? ' AND m.id < ?' : ''}
    ORDER BY m.id DESC LIMIT ?`).all(...params);
  res.json({
    messages: rows.slice(0, limit).map((r) => serializeMessageRow(r, req.user)),
    hasMore: rows.length > limit,
  });
});

// ============================================================ BOOKMARKS ("Saved": private per-user saved messages)
const insertBookmark = db.prepare('INSERT OR IGNORE INTO bookmarks (user_id, message_id, created_at) VALUES (?, ?, ?)');
const deleteBookmark = db.prepare('DELETE FROM bookmarks WHERE user_id = ? AND message_id = ?');
const bookmarksQuery = z.object({
  // Cursor: the last row's savedAt and message id (rows are newest-saved first).
  before: posId.optional(),
  beforeId: posId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Only members can bookmark; the reply is the message as the caller sees it, and their other tabs get it too. */
function setBookmark(req, res, on) {
  const mid = parseId(req.params.messageId);
  const me = req.user.id;
  const row = findMsgById.get(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  requireMember(row.conversation_id, me);
  if (on) {
    if (row.deleted_at != null) throw new HttpError(400, 'Cannot save a deleted message');
    insertBookmark.run(me, mid, now());
  } else {
    deleteBookmark.run(me, mid);
  }
  const message = serializeMessageRow(row, req.user);
  const i = io(req);
  if (i) emitToUser(i, me, 'message:updated', message); // other members never see someone else's bookmarks
  res.json({ message });
}
router.put('/api/messages/:messageId/bookmark', requireAuth, (req, res) => setBookmark(req, res, true));
router.delete('/api/messages/:messageId/bookmark', requireAuth, (req, res) => setBookmark(req, res, false));

// Newest-saved first. Messages the viewer can no longer see drop out: left the conversation, deleted, or hidden by
// moderation (unless they wrote it or are a site admin).
router.get('/api/bookmarks', requireAuth, validate(bookmarksQuery, 'query'), (req, res) => {
  const me = req.user.id;
  const { before, beforeId, limit } = req.query;
  const siteAdmin = isSiteAdmin(req.user);
  const rows = db.prepare(`SELECT m.*, b.created_at AS saved_at FROM bookmarks b
    JOIN messages m ON m.id = b.message_id
    JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = b.user_id
    WHERE b.user_id = ? AND m.deleted_at IS NULL AND (m.hidden_at IS NULL OR m.user_id = ? OR ? = 1)
      AND (? IS NULL OR b.created_at < ? OR (b.created_at = ? AND b.message_id < ?))
    ORDER BY b.created_at DESC, b.message_id DESC LIMIT ?`)
    .all(me, me, siteAdmin ? 1 : 0, before ?? null, before ?? null, before ?? null, beforeId ?? Number.MAX_SAFE_INTEGER, limit + 1);
  res.json({
    bookmarks: rows.slice(0, limit).map((r) => ({ savedAt: r.saved_at, message: serializeMessageRow(r, req.user) })),
    hasMore: rows.length > limit,
  });
});

// ============================================================ CHAT PREFS (sidebar pin / archive)
const prefsSchema = z.object({
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  notify: z.enum(['all', 'mentions', 'none']).optional(),
  folderId: z.number().int().positive().nullable().optional(),
}).refine((v) => v.pinned !== undefined || v.archived !== undefined || v.notify !== undefined || v.folderId !== undefined,
  { message: 'pinned, archived, notify or folderId is required' });

// notify and muted are kept in sync: muted = (notify === 'none').
const setPrefs = db.prepare(`UPDATE conversation_members SET
  pinned = COALESCE(?, pinned), archived = COALESCE(?, archived),
  notify = COALESCE(?, notify), muted = COALESCE(?, muted)
  WHERE conversation_id = ? AND user_id = ?`);

router.patch('/api/conversations/:id/prefs', requireAuth, validate(prefsSchema), (req, res) => {
  const convId = parseId(req.params.id);
  const me = req.user.id;
  requireMember(convId, me);
  const { pinned, archived, notify, folderId } = req.body;
  if (folderId != null && !db.prepare('SELECT id FROM chat_folders WHERE id = ? AND user_id = ?').get(folderId, me)) throw new HttpError(404, 'Folder not found');
  if (folderId !== undefined) db.prepare('UPDATE conversation_members SET folder_id = ? WHERE conversation_id = ? AND user_id = ?').run(folderId, convId, me);
  setPrefs.run(
    pinned === undefined ? null : (pinned ? 1 : 0),
    archived === undefined ? null : (archived ? 1 : 0),
    notify ?? null,
    notify === undefined ? null : (notify === 'none' ? 1 : 0),
    convId, me,
  );
  const conversation = serializeConversation(convId, me);
  const i = io(req);
  if (i) emitToUser(i, me, 'conversation:updated', conversation);
  res.json({ conversation });
});

// ============================================================ CHAT FOLDERS (sidebar categories, private per user)
const FOLDER_MAX = 20;
const folderName = z.string().trim().min(1).max(32).refine((v) => !/\p{Cc}/u.test(v), 'name: no control characters');
const listFolders = (me) => db.prepare('SELECT * FROM chat_folders WHERE user_id = ? ORDER BY position, id').all(me)
  .map((f) => ({ id: f.id, name: f.name, position: f.position, collapsed: !!f.collapsed }));
const sendFolders = (req, res) => {
  const folders = listFolders(req.user.id);
  const i = io(req);
  if (i) emitToUser(i, req.user.id, 'folders:updated', { folders });
  res.json({ folders });
};

router.get('/api/folders', requireAuth, (req, res) => res.json({ folders: listFolders(req.user.id) }));

router.post('/api/folders', requireAuth, validate(z.object({ name: folderName })), (req, res) => {
  const me = req.user.id;
  const n = db.prepare('SELECT COUNT(*) AS n, MAX(position) AS p FROM chat_folders WHERE user_id = ?').get(me);
  if (n.n >= FOLDER_MAX) throw new HttpError(400, `You can have up to ${FOLDER_MAX} categories`);
  db.prepare('INSERT INTO chat_folders (user_id, name, position, created_at) VALUES (?, ?, ?, ?)').run(me, req.body.name, (n.p ?? -1) + 1, now());
  sendFolders(req, res);
});

router.put('/api/folders/order', requireAuth, validate(z.object({ ids: z.array(z.number().int().positive()).max(FOLDER_MAX) })), (req, res) => {
  const set = db.prepare('UPDATE chat_folders SET position = ? WHERE id = ? AND user_id = ?');
  tx(() => req.body.ids.forEach((id, i) => set.run(i, id, req.user.id)));
  sendFolders(req, res);
});

router.patch('/api/folders/:fid', requireAuth, validate(z.object({ name: folderName.optional(), collapsed: z.boolean().optional() })), (req, res) => {
  const { name, collapsed } = req.body;
  db.prepare('UPDATE chat_folders SET name = COALESCE(?, name), collapsed = COALESCE(?, collapsed) WHERE id = ? AND user_id = ?')
    .run(name ?? null, collapsed === undefined ? null : collapsed ? 1 : 0, parseId(req.params.fid), req.user.id);
  sendFolders(req, res);
});

router.delete('/api/folders/:fid', requireAuth, (req, res) => {
  const fid = parseId(req.params.fid);
  tx(() => {
    db.prepare('UPDATE conversation_members SET folder_id = NULL WHERE user_id = ? AND folder_id = ?').run(req.user.id, fid);
    db.prepare('DELETE FROM chat_folders WHERE id = ? AND user_id = ?').run(fid, req.user.id);
  });
  sendFolders(req, res);
});

// ============================================================ SEEN BY (big channels; same privacy rules as read receipts)
router.get('/api/conversations/:id/seen', requireAuth, (req, res) => {
  const convId = parseId(req.params.id);
  const me = req.user.id;
  requireMember(convId, me);
  const mid = Number(req.query.messageId);
  if (!Number.isInteger(mid) || mid <= 0) throw new HttpError(400, 'messageId: required');
  if (req.user.read_receipts === 0) return res.json({ count: 0, users: [], hidden: true });
  const where = `FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ? AND cm.last_read_message_id >= ? AND cm.user_id != ? AND u.read_receipts != 0 AND u.banned_at IS NULL`;
  const count = db.prepare(`SELECT COUNT(*) AS n ${where}`).get(convId, mid, me).n;
  const users = db.prepare(`SELECT u.* ${where} ORDER BY cm.last_read_message_id ASC LIMIT 12`).all(convId, mid, me).map((u) => toPublicUser(u)).filter(Boolean);
  res.json({ count, users });
});

export default router;
