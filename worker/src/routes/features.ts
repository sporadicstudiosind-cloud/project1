import { Hono } from 'hono';
import { crCol } from '../custom-roles';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, batch, first, inList, now, run, stmt } from '../db';
import {
  HttpError, body, query, requireAuth, requireMember, assertCanPost, assertWritable, isBlockedBetween, online, later, type Ctx,
} from '../http';
import {
  serializeConversation, serializeMessage, serializeMessageRow, serializeMessageForViewers, serializeMessages, perMemberConversations, toPublicUser,
} from '../serialize';
import { conversationMemberIds, emitToUsers } from '../hub';
import { saveMentions, emitMentions } from '../mentions';
import { notifyNewMessage } from '../push';
import { queueModeration } from '../moderation';
import { screenBlocklist, recordBlocklistFlags } from '../blocklist';
import { isStaff } from '../permissions';

// Port of server/src/routes/features.js. Mounted at the app root, so every path here is complete.
// Auth is applied per route (requireAuth), never via router-wide middleware.

const r = new Hono<AppEnv>();
const MAX_PINNED = 3;

/** Positive integer path param, or 400 "Invalid id" (same message as the Node server). */
function parseId(c: Ctx, name: string) {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}
const posId = z.coerce.number().int().positive();

/** DMs: either side having blocked the other prevents sending. */
async function assertNotBlockedInDm(c: Ctx, conv: { id: number; type: string }, me: number) {
  if (conv.type !== 'dm') return;
  const others = await all<{ user_id: number }>(c.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?', conv.id, me);
  for (const o of others) {
    if (await isBlockedBetween(c, me, o.user_id)) throw new HttpError(403, 'You cannot message this user');
  }
}

/** Serialized message per member viewer (poll `mine`, moderation flags) and emitted to each. One hub call. */
async function emitMessageToMembers(c: Ctx, convId: number, event: string, messageId: number) {
  const env = c.env;
  const row = await first<any>(env.DB, 'SELECT * FROM messages WHERE id = ?', messageId);
  if (!row) return;
  const viewers = await all<{ id: number; role: string; read_receipts: number }>(env.DB,
    `SELECT u.id AS id, u.role AS role, u.read_receipts AS read_receipts FROM conversation_members cm
     JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`, convId);
  const on = await online(c);
  const perUser = await serializeMessageForViewers(env, row, viewers, on); // fixed query count for any group size
  await emitToUsers(env, viewers.map((v) => v.id), event, null, perUser);
}

/** Viewer-specific conversation:updated to every member (unread counts, mute/pin differ per member). */
async function emitConversationToMembers(c: Ctx, convId: number) {
  const ids = await conversationMemberIds(c.env, convId);
  const perUser = await perMemberConversations(c.env, convId, ids, await online(c));
  await emitToUsers(c.env, ids, 'conversation:updated', null, perUser);
}

/** Loads a poll message and checks the caller is a member of its conversation. */
async function loadPollForMember(c: Ctx) {
  const mid = parseId(c, 'messageId');
  const row = await first<any>(c.env.DB, 'SELECT * FROM messages WHERE id = ?', mid);
  if (!row) throw new HttpError(404, 'Poll not found');
  const poll = await first<any>(c.env.DB, 'SELECT * FROM polls WHERE message_id = ?', mid);
  if (!poll) throw new HttpError(404, 'Poll not found');
  const { conv, member } = await requireMember(c, row.conversation_id);
  return { mid, row, poll, conv, member };
}

// ============================================================ PINS

const pinSchema = z.object({ pinned: z.boolean() });

r.post('/api/conversations/:id/messages/:messageId/pin', requireAuth, async (c) => {
  const input = await body(c, pinSchema);
  const env = c.env;
  const convId = parseId(c, 'id');
  const mid = parseId(c, 'messageId');
  const me = c.get('user').id;
  const { conv, member } = await requireMember(c, convId);
  if (conv.type === 'group' && !['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Owner or admin only');
  const row = await first<any>(env.DB, 'SELECT * FROM messages WHERE id = ? AND conversation_id = ?', mid, convId);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at != null) throw new HttpError(400, 'Cannot pin a deleted message');

  const changed: number[] = [];
  const writes: D1PreparedStatement[] = [];
  const clear = (id: number) => stmt(env.DB, 'UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = ?', id);
  if (input.pinned) {
    if (row.pinned_at == null) {
      const others = (await all<{ id: number }>(env.DB,
        `SELECT id FROM messages WHERE conversation_id = ? AND pinned_at IS NOT NULL AND deleted_at IS NULL AND id != ?
         ORDER BY pinned_at ASC, id ASC`, convId, mid)).map((x) => x.id);
      // The new pin takes one slot, so evict the oldest pins beyond MAX_PINNED - 1 others.
      const evict = others.length - (MAX_PINNED - 1);
      for (let k = 0; k < evict; k++) { writes.push(clear(others[k])); changed.push(others[k]); }
      writes.push(stmt(env.DB, 'UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE id = ?', now(), me, mid));
      changed.push(mid);
    }
  } else if (row.pinned_at != null) {
    writes.push(clear(mid));
    changed.push(mid);
  }
  if (writes.length) await batch(env.DB, writes);

  if (changed.length > 0) {
    for (const id of changed) await emitMessageToMembers(c, convId, 'message:updated', id);
    await emitConversationToMembers(c, convId);
  }
  return c.json({ message: await serializeMessage(env, mid, c.get('user'), await online(c)) });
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
  const seen = new Set<string>();
  v.options.forEach((o, idx) => {
    const key = o.toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['options', idx], message: 'options must be unique' });
    seen.add(key);
  });
});

r.post('/api/conversations/:id/polls', requireAuth, async (c) => {
  const input = await body(c, pollSchema);
  const env = c.env;
  const user = c.get('user');
  assertCanPost(user);
  const convId = parseId(c, 'id');
  const me = user.id;
  const { conv } = await requireMember(c, convId);
  assertWritable(user, conv);
  await assertNotBlockedInDm(c, conv, me);
  const { question, options, multiple, anonymous, quiz } = input;
  const blockHits = await screenBlocklist(env, [question, ...options].join('\n'));

  const t = now();
  const inserted = await first<{ id: number }>(env.DB,
    `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind, has_poll)
     VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, 'user', 1) RETURNING id`, convId, me, question, t);
  const mid = Number(inserted!.id);
  await batch(env.DB, [
    stmt(env.DB, 'INSERT INTO polls (message_id, question, multiple, anonymous, quiz_correct, quiz_explanation) VALUES (?, ?, ?, ?, ?, ?)', mid, question, multiple ? 1 : 0, anonymous ? 1 : 0, quiz ? quiz.correctOptionIndex : null, quiz?.explanation || null),
    ...options.map((text, position) => stmt(env.DB, 'INSERT INTO poll_options (message_id, text, position) VALUES (?, ?, ?)', mid, text, position)),
    stmt(env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId),
    stmt(env.DB, 'UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?', mid, convId, me),
  ]);

  // Mentions first so the serialized message (response and event) carries them. A brand-new poll has no votes or
  // flags, so one serialization is correct for every member.
  const mentioned = await saveMentions(env, mid, convId, question, { online: await online(c), staff: isStaff(user.role) });
  const msg = await serializeMessage(env, mid, user, await online(c));
  await emitToUsers(env, await conversationMemberIds(env, convId), 'message:new', msg);
  await emitMentions(env, mid, convId, { id: me, display_name: user.display_name }, mentioned);
  later(c, recordBlocklistFlags(env, blockHits, mid, me, convId, question));
  later(c, queueModeration(env, mid));
  later(c, notifyNewMessage(env, {
    id: mid, conversationId: convId, senderId: me, senderName: user.display_name, convType: conv.type, convName: conv.name ?? null,
    body: question, attachmentUrl: null, moderationStatus: null, hidden: false, mentionedIds: mentioned, onlineIds: await online(c),
  }, new URL(c.req.url).origin));
  return c.json({ message: msg }, 201);
});

const voteSchema = z.object({ optionIds: z.array(posId).max(10) });

r.post('/api/polls/:messageId/vote', requireAuth, async (c) => {
  const input = await body(c, voteSchema);
  const env = c.env;
  const user = c.get('user');
  assertCanPost(user);
  const { mid, row, poll } = await loadPollForMember(c);
  if (row.deleted_at != null) throw new HttpError(400, 'Poll was deleted');
  if (poll.closed_at != null) throw new HttpError(400, 'Poll is closed');

  const ids = [...new Set(input.optionIds)];
  const valid = new Set((await all<{ id: number }>(env.DB, 'SELECT id FROM poll_options WHERE message_id = ?', mid)).map((o) => o.id));
  for (const id of ids) {
    if (!valid.has(id)) throw new HttpError(400, 'optionIds: option does not belong to this poll');
  }
  if (poll.quiz_correct != null && await first(env.DB,
    'SELECT 1 AS hit FROM poll_votes WHERE user_id = ? AND option_id IN (SELECT id FROM poll_options WHERE message_id = ?)', user.id, mid)) {
    throw new HttpError(409, 'Quiz votes cannot be changed');
  }
  if (!poll.multiple && ids.length !== 1) throw new HttpError(400, 'optionIds: a single-choice poll needs exactly one option');

  const t = now();
  await batch(env.DB, [
    stmt(env.DB, 'DELETE FROM poll_votes WHERE user_id = ? AND option_id IN (SELECT id FROM poll_options WHERE message_id = ?)', user.id, mid),
    ...ids.map((id) => stmt(env.DB, 'INSERT OR IGNORE INTO poll_votes (option_id, user_id, created_at) VALUES (?, ?, ?)', id, user.id, t)),
  ]);

  await emitMessageToMembers(c, row.conversation_id, 'message:updated', mid);
  return c.json({ message: await serializeMessage(env, mid, user, await online(c)) });
});

r.post('/api/polls/:messageId/close', requireAuth, async (c) => {
  const env = c.env;
  const user = c.get('user');
  const { mid, row, poll, conv, member } = await loadPollForMember(c);
  if (row.deleted_at != null) throw new HttpError(400, 'Poll was deleted');
  const isCreator = row.user_id === user.id;
  const isGroupMod = conv.type === 'group' && ['owner', 'admin'].includes(member.role);
  if (!isCreator && !isGroupMod) throw new HttpError(403, 'Only the poll creator or a group owner/admin can close this poll');

  if (poll.closed_at == null) {
    await run(env.DB, 'UPDATE polls SET closed_at = ? WHERE message_id = ?', now(), mid);
    await emitMessageToMembers(c, row.conversation_id, 'message:updated', mid);
  }
  return c.json({ message: await serializeMessage(env, mid, user, await online(c)) });
});

// ============================================================ FORWARD

const forwardSchema = z.object({
  conversationIds: z.array(posId).min(1).max(10),
}).superRefine((v, ctx) => {
  if (new Set(v.conversationIds).size !== v.conversationIds.length) {
    ctx.addIssue({ code: 'custom', path: ['conversationIds'], message: 'conversationIds must be unique' });
  }
});

r.post('/api/messages/:messageId/forward', requireAuth, async (c) => {
  const input = await body(c, forwardSchema);
  const env = c.env;
  const user = c.get('user');
  assertCanPost(user);
  const mid = parseId(c, 'messageId');
  const me = user.id;
  const src = await first<any>(env.DB, 'SELECT * FROM messages WHERE id = ?', mid);
  if (!src) throw new HttpError(404, 'Message not found');
  await requireMember(c, src.conversation_id);
  if (src.deleted_at != null || src.hidden_at != null) throw new HttpError(400, 'This message cannot be forwarded');

  // Validate every target (existence, membership, DM blocks) before writing anything. Bulk queries, in target order.
  const cids = input.conversationIds;
  const L = '(SELECT value FROM json_each(?))';
  const [convRows, memberRows, srcPoll] = await Promise.all([
    all<any>(env.DB, `SELECT * FROM conversations WHERE id IN ${L}`, JSON.stringify(cids)),
    all<{ conversation_id: number }>(env.DB, `SELECT conversation_id FROM conversation_members WHERE user_id = ? AND conversation_id IN ${L}`, me, JSON.stringify(cids)),
    first<any>(env.DB, 'SELECT * FROM polls WHERE message_id = ?', mid),
  ]);
  const convById = new Map(convRows.map((x) => [x.id, x]));
  const memberOf = new Set(memberRows.map((x) => x.conversation_id));
  const targets = cids.map((cid) => {
    const conv = convById.get(cid);
    if (!conv) throw new HttpError(404, 'Conversation not found');
    if (!memberOf.has(cid)) throw new HttpError(403, 'Not a member of this conversation');
    assertWritable(user, conv);
    return conv;
  });
  const dmIds = targets.filter((t) => t.type === 'dm').map((t) => t.id);
  if (dmIds.length) {
    const others = await all<{ user_id: number }>(env.DB,
      `SELECT user_id FROM conversation_members WHERE conversation_id IN (SELECT value FROM json_each(?)) AND user_id != ?`, JSON.stringify(dmIds), me);
    for (const o of others) {
      if (await isBlockedBetween(c, me, o.user_id)) throw new HttpError(403, 'You cannot message this user');
    }
  }

  const forwardedFrom = src.forwarded_from_id ?? src.id;
  const srcOptions = srcPoll ? await all<any>(env.DB, 'SELECT * FROM poll_options WHERE message_id = ? ORDER BY position', mid) : [];

  // Batch 1: insert the copies and read back their ids (D1 batches cannot reference each other's ids).
  const t = now();
  const inserted = await batch(env.DB, targets.map((conv) => stmt(env.DB,
    `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind, has_poll)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'user', ?) RETURNING id`,
    conv.id, me, src.body, src.attachment_url, src.attachment_name, src.attachment_type, t, forwardedFrom, srcPoll ? 1 : 0)));
  const newIds = inserted.map((res) => Number((res.results as any[])[0].id));

  // Batch 2: polls, options, conversation touch, read marker, un-archive for everyone else.
  const rest: D1PreparedStatement[] = [];
  targets.forEach((conv, i) => {
    const nid = newIds[i];
    if (srcPoll) {
      rest.push(stmt(env.DB, 'INSERT INTO polls (message_id, question, multiple, anonymous, quiz_correct, quiz_explanation) VALUES (?, ?, ?, ?, ?, ?)', nid, srcPoll.question, srcPoll.multiple, srcPoll.anonymous, srcPoll.quiz_correct ?? null, srcPoll.quiz_explanation ?? null));
      for (const [position, o] of srcOptions.entries()) {
        rest.push(stmt(env.DB, 'INSERT INTO poll_options (message_id, text, position) VALUES (?, ?, ?)', nid, o.text, position));
      }
    }
    rest.push(stmt(env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, conv.id));
    rest.push(stmt(env.DB, 'UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?', nid, conv.id, me));
    rest.push(stmt(env.DB, "UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND archived = 1 AND user_id != ? AND conversation_id NOT IN (SELECT id FROM conversations WHERE global_kind = 'general')", conv.id, me));
  });
  if (rest.length) await batch(env.DB, rest);

  // Copies have no votes or flags yet, so one serialization serves the sender and every recipient.
  const rows = await all<any>(env.DB, `SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(newIds));
  const byId = new Map(rows.map((x) => [x.id, x]));
  const messages = await serializeMessages(env, newIds.map((id) => byId.get(id)), user, await online(c));

  const memberRowsAll = await all<{ conversation_id: number; user_id: number }>(env.DB,
    `SELECT conversation_id, user_id FROM conversation_members WHERE conversation_id IN (SELECT value FROM json_each(?))`, JSON.stringify(cids));
  for (const [i, conv] of targets.entries()) {
    const ids = memberRowsAll.filter((m) => m.conversation_id === conv.id).map((m) => m.user_id);
    await emitToUsers(env, ids, 'message:new', messages[i]);
    later(c, queueModeration(env, newIds[i]));
  }
  return c.json({ messages }, 201);
});

// ============================================================ BLOCKS

r.get('/api/blocks', requireAuth, async (c) => {
  const rows = await all<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM blocks b JOIN users u ON u.id = b.blocked_id
    WHERE b.blocker_id = ? ORDER BY b.created_at DESC, u.id`, c.get('user').id);
  return c.json({ users: rows.map((u) => toPublicUser(u)) });
});

r.post('/api/blocks/:userId', requireAuth, async (c) => {
  const env = c.env;
  const target = parseId(c, 'userId');
  const me = c.get('user').id;
  if (target === me) throw new HttpError(400, 'You cannot block yourself');
  if (!(await first(env.DB, 'SELECT id FROM users WHERE id = ?', target))) throw new HttpError(404, 'User not found');
  await run(env.DB, 'INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', me, target, now());
  return c.body(null, 204);
});

r.delete('/api/blocks/:userId', requireAuth, async (c) => {
  const target = parseId(c, 'userId');
  await run(c.env.DB, 'DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', c.get('user').id, target);
  return c.body(null, 204);
});

// ============================================================ STARS (per-viewer bookmarks)

const starSchema = z.object({ starred: z.boolean() });

r.post('/api/messages/:messageId/star', requireAuth, async (c) => {
  const input = await body(c, starSchema);
  const env = c.env;
  const mid = parseId(c, 'messageId');
  const me = c.get('user').id;
  const msg = await first<{ conversation_id: number }>(env.DB, 'SELECT conversation_id FROM messages WHERE id = ?', mid);
  if (!msg) throw new HttpError(404, 'Message not found');
  await requireMember(c, msg.conversation_id);
  if (input.starred && (await first(env.DB, 'SELECT 1 AS hit FROM messages WHERE id = ? AND deleted_at IS NOT NULL', mid))) {
    throw new HttpError(400, 'Cannot star a deleted message');
  }
  if (input.starred) await run(env.DB, 'INSERT OR IGNORE INTO stars (user_id, message_id, created_at) VALUES (?, ?, ?)', me, mid, now());
  else await run(env.DB, 'DELETE FROM stars WHERE user_id = ? AND message_id = ?', me, mid);
  return c.body(null, 204);
});

const starsQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Newest first. Messages in conversations the viewer has left drop out of the list.
r.get('/api/stars', requireAuth, async (c) => {
  const { before, limit } = query(c, starsQuery);
  const me = c.get('user');
  const cursor = before ?? null;
  const rows = await all<any>(c.env.DB, `SELECT m.* FROM stars s
      JOIN messages m ON m.id = s.message_id
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = s.user_id
      WHERE s.user_id = ? AND m.deleted_at IS NULL AND (m.hidden_at IS NULL OR m.user_id = ? OR ? = 1) AND (? IS NULL OR m.id < ?)
      ORDER BY m.id DESC LIMIT ?`, me.id, me.id, isStaff(me.role) ? 1 : 0, cursor, cursor, limit + 1);
  const hasMore = rows.length > limit;
  return c.json({ messages: await serializeMessages(c.env, rows.slice(0, limit), me, await online(c)), hasMore });
});

// ============================================================ BOOKMARKS ("Saved": private per-user saved messages)

/** Only members can bookmark. Replies with the message as the caller sees it; their other tabs get it too. */
async function setBookmark(c: Ctx, on: boolean) {
  const env = c.env;
  const mid = parseId(c, 'messageId');
  const user = c.get('user');
  const row = await first<any>(env.DB, 'SELECT * FROM messages WHERE id = ?', mid);
  if (!row) throw new HttpError(404, 'Message not found');
  await requireMember(c, row.conversation_id);
  if (on && row.deleted_at != null) throw new HttpError(400, 'Cannot save a deleted message');
  if (on) await run(env.DB, 'INSERT OR IGNORE INTO bookmarks (user_id, message_id, created_at) VALUES (?, ?, ?)', user.id, mid, now());
  else await run(env.DB, 'DELETE FROM bookmarks WHERE user_id = ? AND message_id = ?', user.id, mid);
  const message = await serializeMessageRow(env, row, user, await online(c));
  later(c, emitToUsers(env, [user.id], 'message:updated', message)); // other members never see someone else's bookmarks
  return c.json({ message });
}
r.put('/api/messages/:messageId/bookmark', requireAuth, (c) => setBookmark(c, true));
r.delete('/api/messages/:messageId/bookmark', requireAuth, (c) => setBookmark(c, false));

const bookmarksQuery = z.object({
  // Cursor: the last row's savedAt and message id (rows are newest-saved first).
  before: z.coerce.number().int().positive().optional(),
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Newest-saved first, one query plus the bulk serializer. Messages the viewer can no longer see drop out: left the
// conversation, deleted, or hidden by moderation (unless they wrote it or are staff).
r.get('/api/bookmarks', requireAuth, async (c) => {
  const { before, beforeId, limit } = query(c, bookmarksQuery);
  const me = c.get('user');
  const cursor = before ?? null;
  const rows = await all<any>(c.env.DB, `SELECT m.*, b.created_at AS saved_at FROM bookmarks b
      JOIN messages m ON m.id = b.message_id
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = b.user_id
      WHERE b.user_id = ? AND m.deleted_at IS NULL AND (m.hidden_at IS NULL OR m.user_id = ? OR ? = 1)
        AND (? IS NULL OR b.created_at < ? OR (b.created_at = ? AND b.message_id < ?))
      ORDER BY b.created_at DESC, b.message_id DESC LIMIT ?`,
    me.id, me.id, isStaff(me.role) ? 1 : 0, cursor, cursor, cursor, beforeId ?? Number.MAX_SAFE_INTEGER, limit + 1);
  const page = rows.slice(0, limit);
  const messages = await serializeMessages(c.env, page, me, await online(c));
  return c.json({ bookmarks: page.map((row, i) => ({ savedAt: row.saved_at, message: messages[i] })), hasMore: rows.length > limit });
});

// ============================================================ CHAT PREFS (sidebar pin / archive)

const prefsSchema = z.object({
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  notify: z.enum(['all', 'mentions', 'none']).optional(),
  folderId: z.number().int().positive().nullable().optional(),
}).refine((v) => v.pinned !== undefined || v.archived !== undefined || v.notify !== undefined || v.folderId !== undefined, { message: 'pinned, archived, notify or folderId is required' });

r.patch('/api/conversations/:id/prefs', requireAuth, async (c) => {
  const input = await body(c, prefsSchema);
  const env = c.env;
  const convId = parseId(c, 'id');
  const me = c.get('user').id;
  await requireMember(c, convId);
  if (input.folderId != null && !(await first(env.DB, 'SELECT id FROM chat_folders WHERE id = ? AND user_id = ?', input.folderId, me))) throw new HttpError(404, 'Folder not found');
  if (input.folderId !== undefined) await run(env.DB, 'UPDATE conversation_members SET folder_id = ? WHERE conversation_id = ? AND user_id = ?', input.folderId, convId, me);
  // notify is the source of truth; muted mirrors it (muted = notify 'none').
  await run(env.DB, `UPDATE conversation_members SET pinned = COALESCE(?, pinned), archived = COALESCE(?, archived),
      notify = COALESCE(?, notify), muted = COALESCE(?, muted) WHERE conversation_id = ? AND user_id = ?`,
    input.pinned === undefined ? null : input.pinned ? 1 : 0,
    input.archived === undefined ? null : input.archived ? 1 : 0,
    input.notify ?? null,
    input.notify === undefined ? null : input.notify === 'none' ? 1 : 0,
    convId, me);
  const conversation = await serializeConversation(env, convId, me, await online(c));
  await emitToUsers(env, [me], 'conversation:updated', conversation);
  return c.json({ conversation });
});

// ============================================================ CHAT FOLDERS (sidebar categories, private per user)

const FOLDER_MAX = 20;
const folderName = z.string().trim().min(1).max(32).refine((v) => !/\p{Cc}/u.test(v), 'name: no control characters');
const serFolder = (f: any) => ({ id: f.id, name: f.name, position: f.position, collapsed: !!f.collapsed });
const listFolders = async (env: AppEnv['Bindings'], me: number) =>
  (await all<any>(env.DB, 'SELECT * FROM chat_folders WHERE user_id = ? ORDER BY position, id', me)).map(serFolder);

r.get('/api/folders', requireAuth, async (c) => c.json({ folders: await listFolders(c.env, c.get('user').id) }));

r.post('/api/folders', requireAuth, async (c) => {
  const me = c.get('user').id;
  const input = await body(c, z.object({ name: folderName }));
  const n = (await first<{ n: number; p: number | null }>(c.env.DB, 'SELECT COUNT(*) AS n, MAX(position) AS p FROM chat_folders WHERE user_id = ?', me))!;
  if (n.n >= FOLDER_MAX) throw new HttpError(400, `You can have up to ${FOLDER_MAX} categories`);
  await run(c.env.DB, 'INSERT INTO chat_folders (user_id, name, position, created_at) VALUES (?, ?, ?, ?)', me, input.name, (n.p ?? -1) + 1, now());
  const folders = await listFolders(c.env, me);
  later(c, emitToUsers(c.env, [me], 'folders:updated', { folders }));
  return c.json({ folders });
});

r.patch('/api/folders/:fid', requireAuth, async (c) => {
  const me = c.get('user').id;
  const fid = parseId(c, 'fid');
  const input = await body(c, z.object({ name: folderName.optional(), collapsed: z.boolean().optional() }));
  await run(c.env.DB, 'UPDATE chat_folders SET name = COALESCE(?, name), collapsed = COALESCE(?, collapsed) WHERE id = ? AND user_id = ?',
    input.name ?? null, input.collapsed === undefined ? null : input.collapsed ? 1 : 0, fid, me);
  const folders = await listFolders(c.env, me);
  later(c, emitToUsers(c.env, [me], 'folders:updated', { folders }));
  return c.json({ folders });
});

r.put('/api/folders/order', requireAuth, async (c) => {
  const me = c.get('user').id;
  const input = await body(c, z.object({ ids: z.array(z.number().int().positive()).max(FOLDER_MAX) }));
  if (input.ids.length) await batch(c.env.DB, input.ids.map((id, i) => stmt(c.env.DB, 'UPDATE chat_folders SET position = ? WHERE id = ? AND user_id = ?', i, id, me)));
  const folders = await listFolders(c.env, me);
  later(c, emitToUsers(c.env, [me], 'folders:updated', { folders }));
  return c.json({ folders });
});

r.delete('/api/folders/:fid', requireAuth, async (c) => {
  const me = c.get('user').id;
  const fid = parseId(c, 'fid');
  // Chats in it go back to the main list.
  await batch(c.env.DB, [
    stmt(c.env.DB, 'UPDATE conversation_members SET folder_id = NULL WHERE user_id = ? AND folder_id = ?', me, fid),
    stmt(c.env.DB, 'DELETE FROM chat_folders WHERE id = ? AND user_id = ?', fid, me),
  ]);
  const folders = await listFolders(c.env, me);
  later(c, emitToUsers(c.env, [me], 'folders:updated', { folders }));
  return c.json({ folders });
});

// ============================================================ SEEN BY (big channels: who has read up to a message)
// DMs and groups carry every member's read position; #general carries no member list, so it asks here.
// Same privacy as everywhere: hidden if I turned read receipts off, and people who turned theirs off are never counted.
r.get('/api/conversations/:id/seen', requireAuth, async (c) => {
  const user = c.get('user');
  const convId = parseId(c, 'id');
  await requireMember(c, convId);
  const mid = Number(c.req.query('messageId'));
  if (!Number.isInteger(mid) || mid <= 0) throw new HttpError(400, 'messageId: required');
  if (user.read_receipts === 0) return c.json({ count: 0, users: [], hidden: true });
  const where = `FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ? AND cm.last_read_message_id >= ? AND cm.user_id != ? AND u.read_receipts != 0 AND u.banned_at IS NULL AND u.deleted_at IS NULL`;
  const [cnt, rows] = await Promise.all([
    first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n ${where}`, convId, mid, user.id),
    all<any>(c.env.DB, `SELECT u.*, ${crCol('u')} ${where} ORDER BY cm.last_read_message_id ASC LIMIT 12`, convId, mid, user.id),
  ]);
  const presence = await online(c);
  return c.json({ count: cnt?.n ?? 0, users: rows.map((u) => toPublicUser(u, presence)).filter(Boolean) });
});

export default r;
