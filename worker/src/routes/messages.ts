import { SHOP_ITEMS } from '../cosmetics';
import { ownsItem } from '../referrals';
// Port of server/src/routes/messages.js. Mounted at /api/conversations/:id/messages.
// Realtime: message events go to the conversation's current members (read from D1 at emit time). Each member gets
// their own copy (serializeMessageForViewers: starred, poll `mine`, hidden-body blanking), built with a fixed query count.
// Moderation and fan-out run after the response via later(). Block mode screens before insert (fail-open).
import { enforceSiteSend } from '../site-control'; // ---- 1.5 ----
import { enforceSanctions } from '../sanctions'; // ---- 1.5 ----
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { all, batch, first, now, run, stmt } from '../db';
import {
  assertCanPost, assertWritable, body as readBody, HttpError, isBlockedBetween, later, online, query, requireAuth, requireMember, type Ctx,
} from '../http';
import { serializeMessage, serializeMessageForViewers, serializeMessages } from '../serialize';
import { emitToUsers, floodGuard } from '../hub';
import { goalTick } from '../groups';
import { simhash, dupeEligible } from '../algo/simhash'; // ---- algo ----
import { getSetting, getAllSettings, audit, permissionsFor } from '../settings';
import { retainStatement } from '../deleted-messages'; // ---- deleted retention ----
import { applyCommand } from '../commands'; // ---- chatfx ----
import { isModerationActive, queueModeration, classifyNow, flagMessage } from '../moderation';
import { saveMentions, emitMentions } from '../mentions';
import { screenBlocklist, recordBlocklistFlags, type BlocklistMatch } from '../blocklist';
import { searchMessagesHandler } from './conversations';
import { isSiteAdmin, isStaff } from '../permissions';
import { MESSAGE_MAX_LONG, hasPerk, messageMaxFor } from '../custom-roles';
import { GIF_URL_RE } from '../gifs';
import { notifyNewMessage } from '../push';
import { scanMessageImage, scannableKey } from '../image-scan'; // ---- image scan ----

const r = new Hono<AppEnv>();

// GET /api/conversations/search/messages also matches this router (its :id is "search"). Answer it with the
// conversations search handler; any other method on that path is a 404, as the Node router fell through to 404.
r.use(async (c, next) => {
  if (c.req.param('id') !== 'search') return next();
  if (c.req.method !== 'GET' || !/\/messages\/?$/.test(new URL(c.req.url).pathname)) throw new HttpError(404, 'Not found');
  let res: Response | undefined;
  await requireAuth(c, async () => { res = await searchMessagesHandler(c); });
  return res;
});
r.use(requireAuth);

const DEDUPE_MS = 10 * 60 * 1000;  // clientId idempotency window

function parseId(value: string | undefined) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

const insertMsgSql = `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, moderation_status, client_id, command, fx)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Parses :id and checks membership (404 / 403). */
async function ctx(c: Ctx) {
  const convId = parseId(c.req.param('id'));
  const { conv, member } = await requireMember(c, convId);
  return { convId, conv, member };
}
async function loadMessage(c: Ctx, convId: number, messageId: number) {
  const row = await first<any>(c.env.DB, 'SELECT * FROM messages WHERE id = ? AND conversation_id = ?', messageId, convId);
  if (!row) throw new HttpError(404, 'Message not found');
  return row;
}
/** Run work after the response. Errors are logged by later(), never thrown into the request. */
function after(c: Ctx, fn: () => Promise<unknown>) {
  later(c, (async () => fn())());
}
async function memberViewers(env: Env, convId: number) {
  return all<{ id: number; role: string; read_receipts: number }>(env.DB,
    `SELECT u.id AS id, u.role AS role, u.read_receipts AS read_receipts FROM conversation_members cm
     JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`, convId);
}
/** The message as each current member sees it, built once for the whole conversation (fixed query count). */
async function viewerCopies(env: Env, convId: number, messageId: number, presence: Set<number>) {
  const row = await first<any>(env.DB, 'SELECT * FROM messages WHERE id = ?', messageId);
  if (!row) return null;
  const viewers = await memberViewers(env, convId);
  return { viewers, copies: await serializeMessageForViewers(env, row, viewers, presence) };
}
/** Broadcast a message event to every member, each with their own copy. Runs after the response. */
function emitMessage(c: Ctx, convId: number, event: string, messageId: number, presence: Set<number>) {
  after(c, async () => {
    const built = await viewerCopies(c.env, convId, messageId, presence);
    if (built) await emitToUsers(c.env, built.viewers.map((v) => v.id), event, null, built.copies);
  });
}

/**
 * `message:replies` {conversationId, messageId, replyCount}: a parent's reply count changed (a reply was sent or deleted).
 * Two small queries after the response instead of re-serializing the parent for every member; clients patch their copy.
 */
function emitReplyCount(c: Ctx, convId: number, parentId: number, memberIds?: number[]) {
  after(c, async () => {
    const row = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM messages WHERE reply_to_id = ? AND deleted_at IS NULL', parentId);
    const ids = memberIds ?? (await all<{ user_id: number }>(c.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', convId)).map((x) => x.user_id);
    await emitToUsers(c.env, ids, 'message:replies', { conversationId: convId, messageId: parentId, replyCount: row?.n ?? 0 });
  });
}

// 'block' = classify before delivery, 'async' = deliver then classify, null = moderation not applied.
async function moderationPlan(c: Ctx, text: string, conv?: { global_kind?: string | null }) {
  if (!text || conv?.global_kind === 'court' || c.get('user')?.role === 'owner' || c.get('user')?.ai_exempt || !(await isModerationActive(c.env))) return null; // the owner, and people the owner exempted
  return (await getSetting(c.env, 'moderation_mode')) === 'block' ? 'block' : 'async';
}
/** Shape of a moderation verdict (moderation.ts types classifyNow loosely). */
type Verdict = { violation: boolean; categories: string[]; severity: 'low' | 'medium' | 'high'; reason: string; model?: string };

/** Block mode: classifyNow returns null when the check fails; the message is then delivered with status 'error'. */
async function screenForBlockMode(c: Ctx, text: string) {
  const verdict = (await classifyNow(c.env, text)) as Verdict | null;
  return { verdict, status: verdict ? 'clean' : 'error' };
}
/** Flag a violation found by a block-mode check (silent: the author is not told about it). */
async function flagBlockViolation(c: Ctx, verdict: Verdict, messageId: number, userId: number, convId: number, text: string) {
  const model = await getSetting(c.env, 'moderation_model');
  after(c, () => flagMessage(c.env, {
    messageId, userId, conversationId: convId, body: text, categories: verdict.categories, severity: verdict.severity,
    reason: verdict.reason, source: 'ai', model, silent: true,
  }));
}

/**
 * Slow mode: a non-exempt sender may post once per slow_mode_seconds in a conversation. Exempt: site admins, group
 * owner/admin and holders of the bypass_slow_mode custom-role perk.
 */
async function enforceSlowMode(c: Ctx, conv: any, member: any) {
  const slow = Number(conv.slow_mode_seconds ?? 0);
  if (!(slow > 0)) return;
  const user = c.get('user');
  const exempt = isSiteAdmin(user.role) || (conv.type === 'group' && ['owner', 'admin'].includes(member.role)) || hasPerk(user, 'bypass_slow_mode');
  if (exempt) return;
  const t = now();
  const last = await first<{ t: number | null }>(c.env.DB,
    'SELECT MAX(created_at) AS t FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = \'user\' AND created_at > ?', conv.id, user.id, t - slow * 1000);
  if (last?.t != null) {
    const retryAfter = Math.max(1, Math.ceil((last.t + slow * 1000 - t) / 1000));
    throw new HttpError(429, `Slow mode is on: wait ${retryAfter}s`, { retryAfter });
  }
}

// --- schemas ---
const listQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().positive().optional(),
  around: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const attachmentSchema = z.object({
  // An uploaded file, or a KLIPY GIF (static.klipy.com; nothing is stored by us). GIF-only messages skip moderation
  // already (moderationPlan returns null for an empty body).
  url: z.string().max(2048).refine((u) => /^\/uploads\/[a-f0-9]{32}(\.[a-z0-9]{1,8})?$/.test(u) || GIF_URL_RE.test(u),
    'attachment.url must be an uploaded file or a KLIPY GIF'),
  name: z.string().trim().min(1).max(255),
  type: z.string().max(255),
});
/** Effects for a single message: two are free, the rest come with owning that send animation (the site owner has them all). */
const FREE_FX = ['gentle', 'loud'];
const ONE_FX = [...FREE_FX, ...Object.keys(SHOP_ITEMS.send)] as [string, ...string[]];
const postSchema = z.object({
  body: z.string().trim().max(MESSAGE_MAX_LONG).default(''), // per-user cap (4000, or more with a perk): assertBodyFits
  replyToId: z.coerce.number().int().positive().nullable().optional(),
  attachment: attachmentSchema.nullable().optional(),
  clientId: z.string().max(64).nullable().optional(),
  fx: z.enum(ONE_FX).nullable().optional(), // one-off send effect
});
const editSchema = z.object({ body: z.string().trim().min(1).max(MESSAGE_MAX_LONG) });
/** 400 unless the body fits this user's cap (the longer_messages perk raises it). `user` must carry custom_roles_json. */
/** Owner override (setting owner_override, on by default): the owner skips length caps and word filters. */
async function ownerFree(c: Ctx): Promise<boolean> {
  return c.get('user')?.role === 'owner' && (await getSetting(c.env, 'owner_override')) !== false;
}
export function assertBodyFits(user: any, body: string | undefined) {
  const max = messageMaxFor(user);
  if ((body?.length ?? 0) > max) throw new HttpError(400, `body: must be at most ${max} characters`);
}
// ---- emoji ---- a reaction is a short unicode emoji or a custom `:shortcode:`
const reactionSchema = z.object({
  emoji: z.string().trim().min(1).max(34).refine((e) => e.length <= 16 || /^:[a-z0-9_]{2,32}:$/.test(e), 'invalid emoji'),
});
const reportSchema = z.object({ reason: z.string().trim().max(500).optional() });

// --- jump to date --- GET ?date=<ms>: the first message sent on or after that moment (else the newest), as an id
// the client can open with ?around=. One indexed lookup (idx_messages_conv_time).
const atQuery = z.object({ date: z.coerce.number().int().nonnegative() });
r.get('/at', async (c) => {
  const { date } = query(c, atQuery);
  const { convId } = await ctx(c);
  const hit = await first<{ id: number }>(c.env.DB,
    'SELECT id FROM messages WHERE conversation_id = ? AND created_at >= ? AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1', convId, date)
    ?? await first<{ id: number }>(c.env.DB, 'SELECT id FROM messages WHERE conversation_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1', convId);
  return c.json({ id: hit?.id ?? null });
});

// --- list (paginated, ascending in response) ---
// ?around=<id> centers a window on a message; ?after=<id> returns the newer page; ?before=<id> the older page (default: latest).
r.get('/', async (c) => {
  const { before, after: afterId, around, limit } = query(c, listQuery);
  const { convId } = await ctx(c);
  const db = c.env.DB;
  const viewer = c.get('user');
  const presence = await online(c);

  if (around) {
    const target = await loadMessage(c, convId, around);
    const beforeN = Math.floor((limit - 1) / 2);
    const afterN = limit - 1 - beforeN;
    const [olderRows, newerRows] = await Promise.all([
      all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, around, beforeN + 1),
      all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?', convId, around, afterN + 1),
    ]);
    const rows = [...olderRows.slice(0, beforeN).reverse(), target, ...newerRows.slice(0, afterN)];
    return c.json({
      messages: await serializeMessages(c.env, rows, viewer, presence),
      hasMore: olderRows.length > beforeN,
      hasNewer: newerRows.length > afterN,
    });
  }

  if (afterId) {
    const rows = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?', convId, afterId, limit + 1);
    return c.json({ messages: await serializeMessages(c.env, rows.slice(0, limit), viewer, presence), hasNewer: rows.length > limit });
  }

  const rows = before
    ? await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, before, limit + 1)
    : await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', convId, limit + 1);
  const hasMore = rows.length > limit;
  const messages = await serializeMessages(c.env, rows.slice(0, limit).reverse(), viewer, presence);
  return c.json({ messages, hasMore, hasNewer: false });
});

// --- replies to one message (ascending, max 200) ---
r.get('/:messageId/replies', async (c) => {
  const { convId } = await ctx(c);
  const mid = parseId(c.req.param('messageId'));
  await loadMessage(c, convId, mid);
  const rows = await all<any>(c.env.DB,
    'SELECT * FROM messages WHERE conversation_id = ? AND reply_to_id = ? ORDER BY id ASC LIMIT 200', convId, mid);
  return c.json({ messages: await serializeMessages(c.env, rows, c.get('user'), await online(c)) });
});

// --- create ---
r.post('/', async (c) => {
  const input = await readBody(c, postSchema);
  const user = c.get('user');
  assertCanPost(user);
  if (!(await ownerFree(c))) assertBodyFits(user, input.body);
  const { convId, conv, member } = await ctx(c);
  const out = await sendMessage(c, { user, convId, conv, member, input, origin: new URL(c.req.url).origin, guard: true });
  return c.json(out.json, out.status);
});

// ---- schedule ---- The send pipeline, shared by POST / and scheduled delivery (schedule.ts). Throws HttpError.
// `guard` (user-initiated sends only, not scheduled delivery): token-bucket flood limit and near-duplicate filter.
export async function sendMessage(c: Ctx, p: { user: any; convId: number; conv: any; member: any; input: z.infer<typeof postSchema>; origin: string; guard?: boolean }) {
  const { user, convId, conv, member, input } = p;
  assertWritable(user, conv);
  const db = c.env.DB;
  const me = user.id;
  const clientId0 = input.clientId || null;
  // Speed: the independent lookups run together instead of one after another (each is a round trip).
  const [ks, presence, dup] = await Promise.all([
    isStaff(user.role) ? null : getAllSettings(c.env),
    online(c),
    clientId0 ? first<{ id: number }>(db,
      // The unary + keeps the planner on idx_messages_client; it was walking the whole recent chat instead.
      'SELECT id FROM messages WHERE user_id = ? AND client_id = ? AND +conversation_id = ? AND +created_at > ? ORDER BY id DESC LIMIT 1',
      me, clientId0, convId, now() - DEDUPE_MS) : null,
    enforceSiteSend(c.env, user, conv), // ---- 1.5 ---- staff-only lockdown, dms kill switch
    enforceSanctions(c.env, user, { hasAttachment: !!input.attachment }), // ---- 1.5 ---- slow / readonly / nomedia (cached index)
  ]);
  // ---- kill switches ---- (staff are never blocked)
  if (ks) {
    if (ks.chats_frozen === true) throw new HttpError(403, 'Chats are paused by staff right now');
    if (ks.dms_locked === true && conv.type === 'dm') throw new HttpError(403, 'Direct messages are paused by staff right now');
  }
  const { replyToId, attachment } = input;
  let text = input.body;
  const clientId = clientId0;
  // ---- chatfx ---- /roll /flip /8ball /shrug: the body becomes the result (randomness is server-side); it then goes through
  // the blocklist and moderation like any message. Unknown /commands stay normal text.
  const fun = text ? applyCommand(text) : null;
  if (fun) text = fun.body;
  // ---- /chatfx ----
  if (!text && !attachment) throw new HttpError(400, 'Message needs a body or an attachment');

  // Idempotent retry: the same (user, clientId) within 10 min returns the message that was already stored.
  if (dup) return { status: 200 as const, json: { message: await serializeMessage(c.env, dup.id, user, presence) } };

  // The checks below are independent of each other: run them together. Any refusal still throws.
  const [, , , hits, , mode] = await Promise.all([
    enforceSlowMode(c, conv, member),
    conv.type === 'dm' ? (async () => {
      const other = await first<{ user_id: number }>(db, 'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ? LIMIT 1', convId, me);
      if (other && await isBlockedBetween(c, me, other.user_id)) throw new HttpError(403, 'You cannot message this user');
    })() : null,
    replyToId ? (async () => {
      const target = await first<{ conversation_id: number }>(db, 'SELECT conversation_id FROM messages WHERE id = ?', replyToId);
      if (!target || target.conversation_id !== convId) throw new HttpError(400, 'replyToId: not in this conversation');
    })() : null,
    (async () => ((await ownerFree(c)) ? [] : await screenBlocklist(c.env, text)))(),
    // ---- algo ---- flood bucket + near-duplicate check in one ChatHub RPC (staff exempt; the bypass_slow_mode perk is not).
    // The SimHash is computed here and compared in the hub's memory: no D1 query, no extra column write.
    p.guard && !isStaff(user.role) ? (async () => {
      const dupeOn = dupeEligible(text) && (await getSetting(c.env, 'spam_dupe_filter')) !== false;
      const free = !conv.is_global && (await getSetting(c.env, 'chat_send_limit')) === false;
      await floodGuard(c.env, me, free ? 'fast' : 'msg', dupeOn ? simhash(text) : null);
    })() : null,
    moderationPlan(c, text, conv),
    (async () => { if (input.fx && !FREE_FX.includes(input.fx) && user.role !== 'owner' && !(await ownsItem(c.env, me, 'send', input.fx))) throw new HttpError(403, 'You do not own that effect yet'); })(),
  ]);
  let screen: Awaited<ReturnType<typeof screenForBlockMode>> | null = null;
  let status: string | null = mode ? 'pending' : null;
  if (mode === 'block') {
    screen = await screenForBlockMode(c, text);
    status = screen.status;
  }

  const t = now();
  const mid = (await run(db, insertMsgSql, convId, me, text, replyToId ?? null,
    attachment?.url ?? null, attachment?.name ?? null, attachment?.type ?? null, t, status, clientId, fun?.command ?? null, input.fx ?? null)).lastInsertRowid;
  const batched = batch(db, [
    stmt(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId),
    stmt(db, 'UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?', mid, convId, me),
    // A new message un-archives the chat for everyone else.
    stmt(db, "UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND archived = 1 AND user_id != ? AND conversation_id NOT IN (SELECT id FROM conversations WHERE global_kind = 'general')", convId, me),
  ]);

  if (screen?.verdict?.violation && screen.verdict.severity !== 'low') await flagBlockViolation(c, screen.verdict, mid, me, convId, text);

  const [ids] = await Promise.all([saveMentions(c.env, mid, convId, text, { online: presence, staff: isStaff(user.role) }), batched]);
  // A hidden #general comes back for the people @mentioned in it (one statement; the client refetches them).
  if (ids.length && conv.global_kind === 'general') {
    const un = await run(db, `UPDATE conversation_members SET archived = 0 WHERE conversation_id = ? AND archived = 1
      AND user_id IN (SELECT value FROM json_each(?))`, convId, JSON.stringify(ids));
    if (un.changes) after(c, () => emitToUsers(c.env, ids, 'conversation:updated', { id: convId }));
  }
  // Speed: answer the sender with their own copy now; everyone else's copies are built and pushed after the response
  // (in a big channel that is one copy per member, which the sender should not wait for).
  const mine = await serializeMessage(c.env, Number(mid), user, presence);
  if (!mine) throw new HttpError(500, 'Message could not be read back');
  const hidden = (mine as any).moderation?.hidden === true;
  after(c, async () => {
    const built = await viewerCopies(c.env, convId, mid, presence);
    if (built) await emitToUsers(c.env, built.viewers.map((v) => v.id), 'message:new', null, built.copies);
    await recordBlocklistFlags(c.env, hits, mid, me, convId, text);
  });
  if (conv.type === 'group' && !conv.is_global) after(c, () => goalTick(c.env, convId, me));
  if (replyToId) emitReplyCount(c, convId, replyToId); // the parent's "N Replies" grows
  if (!hidden) {
    const origin = p.origin;
    after(c, () => notifyNewMessage(c.env, {
      id: mid, conversationId: convId, senderId: me, senderName: user.display_name, convType: conv.type, convName: conv.name ?? null,
      body: text, attachmentUrl: attachment?.url ?? null, moderationStatus: status, hidden, mentionedIds: ids, onlineIds: presence,
    }, origin));
  }
  if (!hidden && ids.length) after(c, () => emitMentions(c.env, mid, convId, { id: me, display_name: user.display_name }, ids));
  if (mode === 'async') after(c, () => queueModeration(c.env, mid));
  // ---- image scan ---- uploaded photos get an AI check after the response (waitUntil); sending never waits for it.
  if (scannableKey(attachment)) {
    if (user.role !== 'owner' && !user.ai_exempt) after(c, () => scanMessageImage(c.env, { messageId: Number(mid), userId: me, conversationId: convId, body: text, attachment }));
  }

  return { status: 201 as const, json: { message: mine } };
}
// ---- /schedule ----

// --- edit (author only) ---
r.patch('/:messageId', async (c) => {
  const input = await readBody(c, editSchema);
  const user = c.get('user');
  assertCanPost(user);
  const { convId, conv } = await ctx(c);
  const mid = parseId(c.req.param('messageId'));
  assertWritable(user, conv);
  const row = await loadMessage(c, convId, mid);
  if (row.user_id !== user.id) throw new HttpError(403, 'Only the author can edit this message');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  if (['roll', 'flip', '8ball'].includes(row.command)) throw new HttpError(400, 'Command results cannot be edited'); // ---- chatfx ----
  const text = input.body;
  const free = await ownerFree(c);
  if (!free) assertBodyFits(user, text);
  const hits = free ? [] : await screenBlocklist(c.env, text);

  const mode = await moderationPlan(c, text, conv);
  let screen: Awaited<ReturnType<typeof screenForBlockMode>> | null = null;
  let status: string | null = mode ? 'pending' : null;
  if (mode === 'block') {
    screen = await screenForBlockMode(c, text);
    status = screen.status;
  }

  const editedAt = now();
  await batch(c.env.DB, [
    // ---- chatfx ---- keep the previous body in the edit history
    stmt(c.env.DB, 'INSERT INTO message_edits (message_id, body, edited_at, editor_id) VALUES (?, ?, ?, ?)', mid, row.body, editedAt, user.id),
    stmt(c.env.DB, 'UPDATE messages SET body = ?, edited_at = ?, moderation_status = COALESCE(?, moderation_status) WHERE id = ?',
      text, editedAt, status, mid),
  ]);
  if (screen?.verdict?.violation && screen.verdict.severity !== 'low') await flagBlockViolation(c, screen.verdict, mid, user.id, convId, text);

  const presence = await online(c);
  await saveMentions(c.env, mid, convId, text, { online: presence, staff: isStaff(user.role) });
  after(c, async () => {
    const built = await viewerCopies(c.env, convId, mid, presence);
    if (built) await emitToUsers(c.env, built.viewers.map((v) => v.id), 'message:updated', null, built.copies);
    await recordBlocklistFlags(c.env, hits, mid, user.id, convId, text);
  });
  if (mode === 'async') after(c, () => queueModeration(c.env, mid));

  return c.json({ message: await serializeMessage(c.env, mid, user, presence) });
});

// --- delete (soft; author, or owner/admin of a group) ---
r.delete('/:messageId', async (c) => {
  const { convId, conv, member } = await ctx(c);
  const user = c.get('user');
  const mid = parseId(c.req.param('messageId'));
  const row = await loadMessage(c, convId, mid);
  const isAuthor = row.user_id === user.id;
  const isGroupMod = conv.type === 'group' && ['owner', 'admin'].includes(member.role);
  if (!isAuthor && !isGroupMod) throw new HttpError(403, 'Not allowed to delete this message');
  if (row.deleted_at == null) {
    const at = now();
    const keep = retainStatement(c.env, await getAllSettings(c.env), mid, user.id, at); // ---- deleted retention ---- copy for staff first
    await batch(c.env.DB, [
      ...(keep ? [keep] : []),
      stmt(c.env.DB, `UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL WHERE id = ?`, at, mid),
      stmt(c.env.DB, 'DELETE FROM reactions WHERE message_id = ?', mid),
      stmt(c.env.DB, 'DELETE FROM message_edits WHERE message_id = ?', mid), // ---- chatfx ----
      stmt(c.env.DB, 'DELETE FROM suggestion_votes WHERE message_id = ?', mid), // ---- algo ----
      stmt(c.env.DB, 'DELETE FROM bookmarks WHERE message_id = ?', mid), // a deleted message leaves everyone's Saved list
    ]);
    emitMessage(c, convId, 'message:updated', mid, await online(c));
    if (row.reply_to_id) emitReplyCount(c, convId, row.reply_to_id); // the parent's "N Replies" drops
  }
  return c.body(null, 204);
});

// ---- chatfx ---- edit history. Visibility: setting edit_history_visibility ('everyone' | 'staff' | 'off'). The author always
// sees their own history. A hidden (moderated) message follows the message's own rule (staff viewers and the author).
async function isEditStaff(c: Ctx, user: any) {
  return isSiteAdmin(user.role) || (await permissionsFor(c.env, user)).includes('delete_messages');
}
r.get('/:messageId/edits', async (c) => {
  const { convId } = await ctx(c);
  const user = c.get('user');
  const mid = parseId(c.req.param('messageId'));
  const row = await loadMessage(c, convId, mid);
  if (row.user_id !== user.id) {
    const mode = (await getSetting(c.env, 'edit_history_visibility')) ?? 'everyone';
    if (mode === 'off') throw new HttpError(403, 'Edit history is turned off');
    if (mode === 'staff' && !(await isEditStaff(c, user))) throw new HttpError(403, 'Edit history is only visible to staff');
    if (row.hidden_at != null && !isStaff(user.role)) throw new HttpError(403, 'Not allowed to view this message');
  }
  if (row.deleted_at != null) return c.json({ edits: [] });
  const rows = await all<{ body: string; edited_at: number }>(c.env.DB, 'SELECT body, edited_at FROM message_edits WHERE message_id = ? ORDER BY id ASC', mid);
  return c.json({ edits: rows.map((e) => ({ body: e.body, editedAt: e.edited_at })) });
});
r.delete('/:messageId/edits', async (c) => {
  const { convId } = await ctx(c);
  const user = c.get('user');
  const mid = parseId(c.req.param('messageId'));
  await loadMessage(c, convId, mid);
  if (!(await isEditStaff(c, user))) throw new HttpError(403, 'Staff only');
  const cnt = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM message_edits WHERE message_id = ?', mid);
  await run(c.env.DB, 'DELETE FROM message_edits WHERE message_id = ?', mid);
  await audit(c.env, user.id, 'message.edits_clear', 'message', mid, { conversationId: convId, count: cnt?.n ?? 0 });
  return c.body(null, 204);
});
// ---- /chatfx ----

// --- reactions (toggle) ---
r.post('/:messageId/reactions', async (c) => {
  const input = await readBody(c, reactionSchema);
  const user = c.get('user');
  assertCanPost(user);
  const { convId } = await ctx(c);
  const mid = parseId(c.req.param('messageId'));
  const row = await loadMessage(c, convId, mid);
  if (row.deleted_at != null) throw new HttpError(400, 'Cannot react to a deleted message');
  if (!isStaff(user.role)) await floodGuard(c.env, user.id, 'rx'); // ---- algo ----
  const { emoji } = input;
  const exists = await first(c.env.DB, 'SELECT 1 AS hit FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', mid, user.id, emoji);
  if (exists) await run(c.env.DB, 'DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', mid, user.id, emoji);
  else await run(c.env.DB, 'INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)', mid, user.id, emoji, now());
  const presence = await online(c);
  emitMessage(c, convId, 'message:updated', mid, presence);
  return c.json({ message: await serializeMessage(c.env, mid, user, presence) });
});

// --- report (member; not own message). Records a flag for admins; does not hide or strike. ---
r.post('/:messageId/report', async (c) => {
  const input = await readBody(c, reportSchema);
  const { convId, conv } = await ctx(c);
  const mid = parseId(c.req.param('messageId'));
  const row = await loadMessage(c, convId, mid);
  const me = c.get('user').id;
  if (row.user_id === me) throw new HttpError(400, 'You cannot report your own message');
  if (conv.global_kind === 'court') throw new HttpError(400, 'Reports go to the mods, so they are off in #court');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  const dup = await first(c.env.DB, "SELECT 1 FROM moderation_flags WHERE message_id = ? AND reporter_id = ? AND source = 'report'", mid, me);
  if (dup) return c.json({ ok: true });
  // flagMessage inserts the open 'report' flag and emits 'moderation:flag' to admins itself.
  after(c, () => flagMessage(c.env, {
    messageId: mid, userId: row.user_id, conversationId: convId, body: row.body, categories: ['reported'],
    severity: 'medium', reason: input.reason ?? '', source: 'report', reporterId: me,
  }));
  return c.json({ ok: true }, 201);
});

export default r;
