import { SHOP_ITEMS } from '../cosmetics.js';
import { ownsItem } from '../referrals.js';
import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import { requireAuth, requireMember, validate, HttpError, assertCanPost, isBlockedBetween } from '../middleware.js';
import { serializeMessage, serializeMessageRow, serializeConversation, emitMessageToMembers } from '../serialize.js';
import { emitToUser, emitToSpectators } from '../socket.js';
import { getSetting, audit } from '../settings.js';
import { isSiteAdmin, can, isStaff } from '../permissions.js';
import { takeFloodToken, checkDuplicate } from '../flood.js'; // ---- algo ----
import { MESSAGE_MAX_LONG, bodyOverLimit, hasPerk } from '../custom-roles.js';
import { applyCommand } from '../commands.js'; // ---- chatfx ----
import { goalTick } from '../groups.js';
import { isModerationActive, classifyText, flagMessage, moderateMessage } from '../moderation.js';
import { queueImageScan } from '../image-scan.js'; // ---- image scan ----
import { saveMentions, emitMentions } from '../mentions.js';
import { screenForBlocklist, recordBlocklistFlag } from '../blocklist.js';
import { GIF_URL_RE } from '../gifs.js';
import { notifyNewMessage } from '../push.js';
import { retainDeletedMessage } from '../deleted-messages.js'; // ---- deleted retention ----

// Mounted at /api/conversations/:id/messages
const router = Router({ mergeParams: true });

// app.js mounts this router before the conversations router, so GET /api/conversations/search/messages
// also matches here with id="search". Hand those requests back to the conversations router.
router.use((req, _res, next) => (req.params.id === 'search' ? next('router') : next()));
router.use(requireAuth);

const CLIENT_ID_WINDOW_MS = 10 * 60 * 1000;

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

const insertMsg = db.prepare(`INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, moderation_status, client_id, command, fx)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const findMsg = db.prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?');
const replyTarget = db.prepare('SELECT conversation_id FROM messages WHERE id = ?');
const findReaction = db.prepare('SELECT 1 AS hit FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?');
const insertReaction = db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)');
const deleteReaction = db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?');
const hiddenAt = db.prepare('SELECT hidden_at FROM messages WHERE id = ?');
const otherDmMember = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ? LIMIT 1');
const existingReport = db.prepare("SELECT 1 FROM moderation_flags WHERE message_id = ? AND reporter_id = ? AND source = 'report'");
const findClientDup = db.prepare(`SELECT id FROM messages WHERE user_id = ? AND conversation_id = ? AND client_id = ? AND created_at >= ?
  ORDER BY id DESC LIMIT 1`);
const lastByUser = db.prepare('SELECT created_at FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = \'user\' ORDER BY id DESC LIMIT 1');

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
const convMemberIds = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?');
const liveReplyCount = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE reply_to_id = ? AND deleted_at IS NULL');
/**
 * `message:replies` {conversationId, messageId, replyCount}: a parent's reply count changed (a reply was sent or deleted).
 * Small on purpose (the worker sends the same event without re-serializing the parent); clients patch the loaded copy.
 */
export function emitReplyCount(io, convId, parentId) {
  if (!io) return;
  const payload = { conversationId: convId, messageId: parentId, replyCount: liveReplyCount.get(parentId).n };
  for (const m of convMemberIds.all(convId)) emitToUser(io, m.user_id, 'message:replies', payload);
  emitToSpectators(io, convId, 'message:replies', payload); // ---- spectate ----
}
const isHidden = (messageId) => hiddenAt.get(messageId)?.hidden_at != null;

// 'block' = classify before delivery, 'async' = deliver then classify, null = moderation not applied.
function moderationPlan(body, conv) {
  if (conv?.global_kind === 'court' || !isModerationActive() || !body) return null;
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
  after: z.coerce.number().int().positive().optional(),
  around: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const attachmentSchema = z.object({
  // An uploaded file, or a KLIPY GIF (static.klipy.com; nothing is stored by us). GIF-only messages skip moderation already
  // (moderationPlan returns null for an empty body).
  url: z.string().max(2048).refine((u) => /^\/uploads\/[a-f0-9]{32}(\.[a-z0-9]{1,8})?$/.test(u) || GIF_URL_RE.test(u),
    'attachment.url must be an uploaded file or a KLIPY GIF'),
  name: z.string().trim().min(1).max(255),
  type: z.string().max(255),
});
/** Effects for a single message: two are free, the rest come with owning that send animation (the site owner has them all). */
const FREE_FX = ['gentle', 'loud'];
const ONE_FX = [...FREE_FX, ...Object.keys(SHOP_ITEMS.send)];
const postSchema = z.object({
  body: z.string().trim().max(MESSAGE_MAX_LONG).default(''), // per-user cap (4000, or more with a perk) checked below
  replyToId: z.coerce.number().int().positive().nullable().optional(),
  attachment: attachmentSchema.nullable().optional(),
  clientId: z.string().trim().min(1).max(64).nullable().optional(),
  fx: z.enum(ONE_FX).nullable().optional(), // one-off send effect
});
const editSchema = z.object({ body: z.string().trim().min(1).max(MESSAGE_MAX_LONG) });
/** 400 unless the body fits this user's cap (longer_messages perk raises it). */
export function assertBodyFits(user, body) {
  const max = bodyOverLimit(user, body);
  if (max) throw new HttpError(400, `body: must be at most ${max} characters`);
}
// ---- emoji ---- a reaction is a short unicode emoji or a custom `:shortcode:`
const reactionSchema = z.object({
  emoji: z.string().trim().min(1).max(34).refine((e) => e.length <= 16 || /^:[a-z0-9_]{2,32}:$/.test(e), 'invalid emoji'),
});
const reportSchema = z.object({ reason: z.string().trim().max(500).optional() });

const rowsToMessages = (rows, viewer) => rows.map((r) => serializeMessageRow(r, viewer));

// --- list ---
// Default / ?before=: latest or older page, ascending. ?after=: newer page. ?around=: window centred on a message.
router.get('/', validate(listQuery, 'query'), (req, res) => {
  const { convId } = ctx(req);
  const { before, after, around, limit } = req.query;

  if (around) {
    const target = findMsg.get(around, convId);
    if (!target) throw new HttpError(404, 'Message not found');
    // Split the quota (limit - 1 besides the target) between older and newer, giving any unused side to the other.
    const total = limit - 1;
    const older = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?')
      .all(convId, around, total + 1);
    const newer = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
      .all(convId, around, total + 1);
    const oAvail = Math.min(older.length, total);
    const nAvail = Math.min(newer.length, total);
    let o = Math.min(oAvail, Math.floor(total / 2));
    const n = Math.min(nAvail, total - o);
    o = Math.min(oAvail, total - n);
    const rows = [...older.slice(0, o).reverse(), target, ...newer.slice(0, n)];
    return res.json({
      messages: rowsToMessages(rows, req.user),
      hasMore: older.length > o,
      hasNewer: newer.length > n,
    });
  }

  if (after) {
    const rows = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
      .all(convId, after, limit + 1);
    return res.json({ messages: rowsToMessages(rows.slice(0, limit), req.user), hasNewer: rows.length > limit });
  }

  const rows = before
    ? db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(convId, before, limit + 1)
    : db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(convId, limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  // The latest page has nothing newer; an older page may still have newer messages after it.
  const hasNewer = before && page.length
    ? !!db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id > ? LIMIT 1').get(convId, page[page.length - 1].id)
    : false;
  res.json({ messages: rowsToMessages(page, req.user), hasMore, hasNewer });
});

// --- replies to one message (ascending, max 200) ---
router.get('/:messageId/replies', (req, res) => {
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  loadMessage(convId, mid);
  const rows = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND reply_to_id = ? ORDER BY id ASC LIMIT 200')
    .all(convId, mid);
  res.json({ messages: rowsToMessages(rows, req.user) });
});

// --- create ---
router.post('/', validate(postSchema), async (req, res) => {
  assertCanPost(req.user);
  assertBodyFits(req.user, req.body.body);
  const { convId, conv, member } = ctx(req);
  const out = await sendMessage({
    io: req.app.get('io'), user: req.user, convId, conv, member, input: req.body,
    origin: `${req.protocol}://${req.get('host')}`, guard: true,
  });
  res.status(out.status).json(out.json);
});

// ---- schedule ---- The send pipeline, shared by POST / and scheduled delivery (schedule.js). Returns {status, json}; throws HttpError.
// `guard` (user-initiated sends only, not scheduled delivery): token-bucket flood limit and near-duplicate filter.
export async function sendMessage({ io, user, convId, conv, member, input, origin = '', guard = false }) {
  const me = user.id;
  let { body } = input;
  const { replyToId, attachment, clientId } = input;
  // ---- chatfx ---- /roll /flip /8ball /shrug: the body becomes the result (randomness is server-side); it then goes through
  // the blocklist and moderation like any message. Unknown /commands stay normal text.
  const fun = body ? applyCommand(body) : null;
  if (fun) body = fun.body;
  // ---- /chatfx ----
  if (!body && !attachment) throw new HttpError(400, 'Message needs a body or an attachment');

  // Idempotent retry: same sender + conversation + clientId within 10 minutes returns the stored message.
  const dupFrom = now() - CLIENT_ID_WINDOW_MS;
  const existingId = (clientId ? findClientDup.get(me, convId, clientId, dupFrom) : undefined)?.id;
  if (existingId) return { status: 200, json: { message: serializeMessage(existingId, user) } };

  if (conv.type === 'dm') {
    const other = otherDmMember.get(convId, me);
    if (other && isBlockedBetween(me, other.user_id)) throw new HttpError(403, 'You cannot message this user');
  }
  if (replyToId) {
    const target = replyTarget.get(replyToId);
    if (!target || target.conversation_id !== convId) throw new HttpError(400, 'replyToId: not in this conversation');
  }

  if (input.fx && !FREE_FX.includes(input.fx) && user.role !== 'owner' && !ownsItem(me, 'send', input.fx)) throw new HttpError(403, 'You do not own that effect yet');

  // Slow mode: group owner/admin, site admins and holders of the bypass_slow_mode perk are exempt.
  const exempt = (conv.type === 'group' && ['owner', 'admin'].includes(member.role)) || isSiteAdmin(user) || hasPerk(user.id, 'bypass_slow_mode');
  const slow = conv.slow_mode_seconds ?? 0;
  if (slow > 0 && !exempt) {
    const last = lastByUser.get(convId, me);
    const waitMs = last ? last.created_at + slow * 1000 - now() : 0;
    if (waitMs > 0) {
      const retryAfter = Math.ceil(waitMs / 1000);
      return { status: 429, json: { error: `Slow mode is on: wait ${retryAfter}s`, retryAfter } };
    }
  }

  const flagHits = screenForBlocklist(body);

  // ---- algo ---- flood bucket, then near-duplicate check (staff exempt; the bypass_slow_mode perk is not).
  if (guard && !isStaff(user.role)) {
    const limited = takeFloodToken(me, !conv.is_global && getSetting('chat_send_limit') === false ? 'fast' : 'msg');
    if (limited) return { status: 429, json: limited };
    if (getSetting('spam_dupe_filter') !== false) {
      const dupe = checkDuplicate(me, body);
      if (dupe) return { status: 429, json: dupe };
    }
  }

  const mode = moderationPlan(body, conv);
  let screen = null;
  let status = mode ? 'pending' : null;
  if (mode === 'block') {
    screen = await screenForBlockMode(body);
    status = screen.error ? 'error' : 'clean';
  }

  const t = now();
  const result = tx(() => {
    // Re-check inside the transaction: a concurrent retry may have inserted the same clientId while we awaited.
    const dup = clientId ? findClientDup.get(me, convId, clientId, dupFrom) : undefined;
    if (dup) return { id: dup.id, duplicate: true };
    const info = insertMsg.run(
      convId, me, body, replyToId ?? null,
      attachment?.url ?? null, attachment?.name ?? null, attachment?.type ?? null, t, status, clientId ?? null, fun?.command ?? null, input.fx ?? null,
    );
    const mid = Number(info.lastInsertRowid);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, convId);
    db.prepare('UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?').run(mid, convId, me);
    // A new message un-archives the chat for everyone else (#general: only for people it @mentions, below).
    db.prepare("UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND user_id != ? AND conversation_id NOT IN (SELECT id FROM conversations WHERE global_kind = 'general')").run(convId, me);
    return { id: mid, duplicate: false };
  });
  if (result.duplicate) return { status: 200, json: { message: serializeMessage(result.id, user) } };
  const id = result.id;

  const v = screen?.verdict;
  if (v?.violation && v.severity !== 'low') {
    flagMessage({
      messageId: id, userId: me, conversationId: convId, body, categories: v.categories, severity: v.severity,
      reason: v.reason, source: 'ai', model: getSetting('moderation_model'), silent: true,
    });
  }
  recordBlocklistFlag({ flagHits, messageId: id, userId: me, conversationId: convId, body });

  const hidden = isHidden(id);
  const ids = saveMentions(id, convId, body);
  // A hidden #general comes back for the people @mentioned in it.
  if (ids.length && conv.global_kind === 'general') {
    const un = db.prepare('UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND user_id = ? AND archived = 1');
    for (const uid of ids) if (un.run(convId, uid).changes) emitToUser(io, uid, 'conversation:updated', serializeConversation(convId, uid));
  }
  emitMessageToMembers(io, convId, 'message:new', id);
  if (conv.type === 'group' && !conv.is_global) goalTick(io, convId, me);
  if (replyToId) {
    emitMessageToMembers(io, convId, 'message:updated', replyToId); // parent's replyCount changed
    emitReplyCount(io, convId, replyToId);
  }
  if (!hidden && ids.length && io) emitMentions(io, id, convId, me, ids);
  if (mode === 'async') void moderateMessage(id);
  // ---- image scan ---- uploaded photos get an AI check in the background (no-op unless a scanner hook is installed).
  queueImageScan({ messageId: id, userId: me, conversationId: convId, body, attachment });
  if (!hidden) void notifyNewMessage(id, { origin });

  return { status: 201, json: { message: serializeMessage(id, user) } };
}
// ---- /schedule ----

// --- edit (author only) ---
router.patch('/:messageId', validate(editSchema), async (req, res) => {
  assertCanPost(req.user);
  const { convId, conv } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  if (row.user_id !== req.user.id) throw new HttpError(403, 'Only the author can edit this message');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  if (['roll', 'flip', '8ball'].includes(row.command)) throw new HttpError(400, 'Command results cannot be edited'); // ---- chatfx ----
  const { body } = req.body;
  assertBodyFits(req.user, body);

  const flagHits = screenForBlocklist(body);

  const mode = moderationPlan(body, conv);
  let screen = null;
  let status = mode ? 'pending' : null;
  if (mode === 'block') {
    screen = await screenForBlockMode(body);
    status = screen.error ? 'error' : 'clean';
  }

  const editedAt = now();
  tx(() => {
    // ---- chatfx ---- keep the previous body in the edit history
    db.prepare('INSERT INTO message_edits (message_id, body, edited_at, editor_id) VALUES (?, ?, ?, ?)').run(mid, row.body, editedAt, req.user.id);
    db.prepare('UPDATE messages SET body = ?, edited_at = ?, moderation_status = COALESCE(?, moderation_status) WHERE id = ?')
      .run(body, editedAt, status, mid);
  });
  const v = screen?.verdict;
  if (v?.violation && v.severity !== 'low') {
    flagMessage({
      messageId: mid, userId: req.user.id, conversationId: convId, body, categories: v.categories, severity: v.severity,
      reason: v.reason, source: 'ai', model: getSetting('moderation_model'), silent: true,
    });
  }
  recordBlocklistFlag({ flagHits, messageId: mid, userId: req.user.id, conversationId: convId, body });

  saveMentions(mid, convId, body);
  emitMessageToMembers(req.app.get('io'), convId, 'message:updated', mid);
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
      const at = now();
      retainDeletedMessage(mid, req.user.id, at); // ---- deleted retention ---- copy for staff before the wipe
      db.prepare(`UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL WHERE id = ?`)
        .run(at, mid);
      db.prepare('DELETE FROM reactions WHERE message_id = ?').run(mid);
      db.prepare('DELETE FROM message_edits WHERE message_id = ?').run(mid); // ---- chatfx ----
      db.prepare('DELETE FROM suggestion_votes WHERE message_id = ?').run(mid); // ---- algo ----
      db.prepare('DELETE FROM bookmarks WHERE message_id = ?').run(mid); // a deleted message leaves everyone's Saved list
    });
    emitMessageToMembers(req.app.get('io'), convId, 'message:updated', mid);
    if (row.reply_to_id) emitReplyCount(req.app.get('io'), convId, row.reply_to_id); // the parent's "N Replies" drops
  }
  res.status(204).end();
});

// ---- chatfx ---- edit history. Visibility: setting edit_history_visibility ('everyone' | 'staff' | 'off'). The author always
// sees their own history. A hidden (moderated) message follows the message's own rule: site admins and the author only.
const isEditStaff = (user) => isSiteAdmin(user) || can(user, 'delete_messages');
router.get('/:messageId/edits', (req, res) => {
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  const isAuthor = row.user_id === req.user.id;
  const mode = getSetting('edit_history_visibility') ?? 'everyone';
  if (!isAuthor) {
    if (mode === 'off') throw new HttpError(403, 'Edit history is turned off');
    if (mode === 'staff' && !isEditStaff(req.user)) throw new HttpError(403, 'Edit history is only visible to staff');
    if (row.hidden_at != null && !isSiteAdmin(req.user)) throw new HttpError(403, 'Not allowed to view this message');
  }
  if (row.deleted_at != null) return res.json({ edits: [] });
  const edits = db.prepare('SELECT body, edited_at FROM message_edits WHERE message_id = ? ORDER BY id ASC').all(mid)
    .map((e) => ({ body: e.body, editedAt: e.edited_at }));
  res.json({ edits });
});
router.delete('/:messageId/edits', (req, res) => {
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  loadMessage(convId, mid);
  if (!isEditStaff(req.user)) throw new HttpError(403, 'Staff only');
  const info = db.prepare('DELETE FROM message_edits WHERE message_id = ?').run(mid);
  audit(req.user.id, 'message.edits_clear', 'message', mid, { conversationId: convId, count: Number(info.changes) });
  res.status(204).end();
});
// ---- /chatfx ----

// --- reactions (toggle) ---
router.post('/:messageId/reactions', validate(reactionSchema), (req, res) => {
  assertCanPost(req.user);
  const { convId } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  if (row.deleted_at != null) throw new HttpError(400, 'Cannot react to a deleted message');
  const me = req.user.id;
  const limited = isStaff(req.user.role) ? null : takeFloodToken(me, 'rx'); // ---- algo ----
  if (limited) throw new HttpError(429, limited.error, { retryAfter: limited.retryAfter, reason: limited.reason });
  const { emoji } = req.body;
  const exists = findReaction.get(mid, me, emoji);
  tx(() => {
    if (exists) deleteReaction.run(mid, me, emoji);
    else insertReaction.run(mid, me, emoji, now());
  });
  emitMessageToMembers(req.app.get('io'), convId, 'message:updated', mid);
  res.json({ message: serializeMessage(mid, req.user) });
});

// --- report (member; not own message). Records a flag for admins; does not hide or strike. ---
router.post('/:messageId/report', validate(reportSchema), (req, res) => {
  const { convId, conv } = ctx(req);
  const mid = parseId(req.params.messageId);
  const row = loadMessage(convId, mid);
  const me = req.user.id;
  if (row.user_id === me) throw new HttpError(400, 'You cannot report your own message');
  if (conv.global_kind === 'court') throw new HttpError(400, 'Reports go to the mods, so they are off in #court');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  if (existingReport.get(mid, me)) return res.json({ ok: true });
  flagMessage({
    messageId: mid, userId: row.user_id, conversationId: convId, body: row.body, categories: ['reported'],
    severity: 'medium', reason: req.body.reason ?? '', source: 'report', reporterId: me,
  });
  res.status(201).json({ ok: true });
});

export default router;
