import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now, globalLabel, globalMembersNote } from '../db.js';
import { requireAuth, requireMember, validate, HttpError, isBlockedBetween, assertCanPost } from '../middleware.js';
import { serializeConversation, serializeMessageRow, toPublicUser, emitMessageToMembers } from '../serialize.js';
import { GROUP_MAX } from '../groups.js';
import { isSiteAdmin } from '../permissions.js';
import { screenForBlocklist } from '../blocklist.js';
import { emitToUser, emitToConversation } from '../socket.js';
import { THEMES, THEME_IDS, isUltraEffect, themesUnlockedForAll } from '../themes.js';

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
export function currentMemberIds(convId) {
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
const addMembersSchema = z.object({ userIds: z.array(posId).min(1).max(200) });
const readSchema = z.object({ messageId: z.coerce.number().int().min(0) });
const muteSchema = z.object({ muted: z.boolean() });
const mediaQuery = z.object({
  kind: z.enum(['images', 'files', 'links']),
  before: posId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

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
      WHERE messages_fts MATCH ? AND m.deleted_at IS NULL AND m.hidden_at IS NULL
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

// --- rename / topic (group, owner/admin) and slow mode (group owner/admin or site admin) ---
router.patch('/:id', validate(patchSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const { name, topic, slowModeSeconds, avatarUrl, theme } = req.body;
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  const member = memberRow.get(convId, me);
  // The suggestion box has no owner: site staff (owner/admin) moderate it instead.
  const isGroupMod = !!member && conv.type === 'group' && (conv.is_global ? isSiteAdmin(req.user) : ['owner', 'admin'].includes(member.role));
  const siteAdminSlowMode = slowModeSeconds !== undefined && isSiteAdmin(req.user);
  if (!member && !siteAdminSlowMode) throw new HttpError(403, 'Not a member of this conversation');

  if (slowModeSeconds !== undefined) {
    if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can use slow mode');
    if (!isGroupMod && !isSiteAdmin(req.user)) throw new HttpError(403, 'Owner or admin only');
  }
  if (name !== undefined || topic !== undefined || avatarUrl !== undefined) {
    if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can be edited');
    if (conv.is_global && !isSiteAdmin(req.user)) throw new HttpError(403, `Only staff can edit ${globalLabel(conv)}`);
    // Any member may rename a group or change its topic/photo (iMessage-style); slow mode stays owner/admin.
  }

  if (theme !== undefined && !member) throw new HttpError(403, 'Not a member of this conversation');
  if (theme !== undefined && conv.is_global && !isSiteAdmin(req.user)) throw new HttpError(403, `Only staff can edit ${globalLabel(conv)}`);
  const themeNotice = theme !== undefined ? chatThemeNotice(conv, convId, me, theme, isSiteAdmin(req.user)) : null;
  // ---- chatfx ---- 1 when staff set a theme that not every member has unlocked (exempt from the re-check on join)
  const staffThemeFlag = theme != null && isSiteAdmin(req.user) && !chatThemeAvailability(conv, convId).has(theme) ? 1 : 0;
  // ---- /chatfx ----
  let themeMsgId = null;
  tx(() => {
    if (theme !== undefined) {
      db.prepare('UPDATE conversations SET theme = ?, theme_by_staff = ? WHERE id = ?').run(theme, staffThemeFlag, convId);
      themeMsgId = Number(insertSystemMsg.run(convId, me, themeNotice, now()).lastInsertRowid);
    }
    if (name !== undefined) db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(name, convId);
    if (topic !== undefined) db.prepare('UPDATE conversations SET topic = ? WHERE id = ?').run(topic, convId);
    if (avatarUrl !== undefined) db.prepare('UPDATE conversations SET avatar_url = ? WHERE id = ?').run(avatarUrl, convId);
    if (slowModeSeconds !== undefined) db.prepare('UPDATE conversations SET slow_mode_seconds = ? WHERE id = ?').run(slowModeSeconds, convId);
    touchConv.run(now(), convId);
  });
  if (themeMsgId) emitMessageToMembers(req.app.get('io'), convId, 'message:new', themeMsgId);
  notifyMembers(req, convId, 'conversation:updated', currentMemberIds(convId));
  res.json({ conversation: serializeConversation(convId, me) });
});

/** Adds people to a group and tells everyone. `by` posts the theme-reset note, if any. */
export function joinMembers(req, conv, convId, by, added, before) {
  const t = now();
  tx(() => {
    for (const uid of added) insertMember.run(convId, uid, 'member', t);
    touchConv.run(t, convId);
  });
  // ---- chatfx ---- re-check the chat theme against the new members (staff-set themes are exempt)
  const resetMsgId = resetThemeIfUnavailable(conv, convId, by);
  if (resetMsgId) emitMessageToMembers(req.app.get('io'), convId, 'message:new', resetMsgId);
  joinRoom(req, added, convId);
  notifyMembers(req, convId, 'conversation:new', added);
  notifyMembers(req, convId, 'conversation:updated', before);
}

// --- add members (group, owner/admin) ---
router.post('/:id/members', validate(addMembersSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const { conv, member } = requireMember(convId, me);
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));
  if (conv.type !== 'group') throw new HttpError(400, 'Only group conversations can have members added');
  const manager = ['owner', 'admin'].includes(member.role) || req.user.role === 'owner'; // the site owner can always add
  assertCanPost(req.user);

  const ids = [...new Set(req.body.userIds)];
  for (const uid of ids) {
    if (!getUser.get(uid)) throw new HttpError(400, `userIds: user ${uid} does not exist`);
  }
  const before = currentMemberIds(convId);
  const added = ids.filter((id) => !before.includes(id));
  if (added.length && before.length + added.length > GROUP_MAX) throw new HttpError(409, 'This group is full');
  if (!manager) { // any member can add people, except someone an admin removed or someone they have a block with
    for (const uid of added) {
      if (db.prepare('SELECT 1 FROM group_bans WHERE conversation_id = ? AND user_id = ?').get(convId, uid)) throw new HttpError(403, 'An admin removed them from this group, so only an admin can add them back');
      if (isBlockedBetween(me, uid)) throw new HttpError(403, 'You cannot add this person');
    }
  }
  if (added.length > 0) {
    joinMembers(req, conv, convId, me, added, before);
    for (const uid of added) db.prepare('DELETE FROM group_bans WHERE conversation_id = ? AND user_id = ?').run(convId, uid);
  }
  res.json({ conversation: serializeConversation(convId, me) });
});

// --- remove member / leave ---
router.delete('/:id/members/:userId', (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const targetId = parseId(req.params.userId);
  const { conv, member } = requireMember(convId, me);
  if (conv.is_global) throw new HttpError(403, globalMembersNote(conv));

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
    if (targetId !== me) db.prepare('INSERT OR IGNORE INTO group_bans (conversation_id, user_id) VALUES (?, ?)').run(convId, targetId);
    touchConv.run(now(), convId);
    return { deleted: false, remaining: remaining.map((r) => r.user_id) };
  });

  const io = req.app.get('io');
  if (io) emitToUser(io, targetId, 'conversation:removed', { id: convId });
  leaveRoom(req, targetId, convId);
  if (!result.deleted) notifyMembers(req, convId, 'conversation:updated', result.remaining.filter((id) => id !== targetId));
  res.status(204).end();
});

// --- nickname (any member can set or clear any member's nickname, in this conversation only) ---
const nicknameSchema = z.object({ nickname: z.string().max(200).nullable() });
const NICK_WINDOW_MS = 60_000;
const NICK_LIMIT = 20;
const nickHits = new Map(); // userId -> recent change timestamps (best effort, per process)
function nicknameRateLimit(userId) {
  const t = Date.now();
  const recent = (nickHits.get(userId) ?? []).filter((x) => t - x < NICK_WINDOW_MS);
  if (recent.length >= NICK_LIMIT) throw new HttpError(429, 'Too many nickname changes, try again in a minute');
  recent.push(t);
  nickHits.set(userId, recent);
  if (nickHits.size > 5000) for (const [k, v] of nickHits) if (!v.some((x) => t - x < NICK_WINDOW_MS)) nickHits.delete(k);
}
const insertSystemMsg = db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')");

router.patch('/:id/members/:userId', validate(nicknameSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  const targetId = parseId(req.params.userId);
  const { conv } = requireMember(convId, me);
  if (conv.is_global) throw new HttpError(403, `Nicknames are not available in ${globalLabel(conv)}`);
  const target = memberRow.get(convId, targetId);
  if (!target) throw new HttpError(404, 'Member not found');
  if (targetId !== me && isBlockedBetween(me, targetId)) throw new HttpError(403, 'You cannot change this user\'s nickname');

  const raw = req.body.nickname;
  const nickname = raw == null ? null : raw.trim() || null;
  if (nickname !== null) {
    if (nickname.length > 32 || /\p{Cc}/u.test(nickname)) throw new HttpError(400, 'nickname: must be 1-32 characters');
    screenForBlocklist(nickname); // throws 400 with the generic blocked message; never echoes the match
  }
  nicknameRateLimit(me);

  const actor = db.prepare('SELECT display_name FROM users WHERE id = ?').get(me);
  const subject = db.prepare('SELECT display_name FROM users WHERE id = ?').get(targetId);
  const t = now();
  const mid = tx(() => {
    db.prepare('UPDATE conversation_members SET nickname = ? WHERE conversation_id = ? AND user_id = ?').run(nickname, convId, targetId);
    const who = targetId === me ? 'their own' : `${subject?.display_name ?? 'someone'}'s`;
    const text = nickname === null
      ? `${actor?.display_name ?? 'Someone'} cleared ${who} nickname`
      : `${actor?.display_name ?? 'Someone'} set ${who} nickname to "${nickname}"`;
    const id = Number(insertSystemMsg.run(convId, me, text, t).lastInsertRowid);
    touchConv.run(t, convId);
    return id;
  });
  emitMessageToMembers(req.app.get('io'), convId, 'message:new', mid);
  notifyMembers(req, convId, 'conversation:updated', currentMemberIds(convId));
  res.json({ conversation: serializeConversation(convId, me) });
});

// --- per-chat theme (any member; the theme must be unlocked for every current member) ---
/** Theme ids usable in this chat. The suggestion box (every user is a member) only allows free themes. */
function chatThemeAvailability(conv, convId) {
  if (conv.is_global) return new Set(THEMES.filter((t) => !t.req).map((t) => t.id));
  return themesUnlockedForAll(currentMemberIds(convId));
}

router.get('/:id/themes', (req, res) => {
  const convId = parseId(req.params.id);
  const { conv } = requireMember(convId, req.user.id);
  const ok = chatThemeAvailability(conv, convId);
  res.json({ themes: THEMES.filter((t) => !isUltraEffect(t.id)).map((t) => ({ id: t.id, name: t.name, availableForAll: ok.has(t.id) })), current: conv.theme ?? null, canOverride: isSiteAdmin(req.user) });
});

// ---- chatfx ----
/** After members join: when the theme is no longer unlocked for everyone (and not set by staff), clears it and posts a system message. */
function resetThemeIfUnavailable(conv, convId, me) {
  const row = db.prepare('SELECT theme, theme_by_staff FROM conversations WHERE id = ?').get(convId);
  if (!row?.theme || row.theme_by_staff) return null;
  if (chatThemeAvailability(conv, convId).has(row.theme)) return null;
  const name = THEMES.find((t) => t.id === row.theme)?.name ?? row.theme;
  return tx(() => {
    db.prepare('UPDATE conversations SET theme = NULL, theme_by_staff = 0 WHERE id = ?').run(convId);
    return Number(insertSystemMsg.run(convId, me, `Chat theme reset: not everyone has ${name}`, now()).lastInsertRowid);
  });
}
// ---- /chatfx ----

/** Validates a new chat theme and returns the system message text announcing it. */
function chatThemeNotice(conv, convId, me, theme, override = false) {
  if (theme !== null) {
    if (!THEME_IDS.includes(theme)) throw new HttpError(400, 'Unknown theme');
    // Owner/admin override: staff may set any theme, unlocked or not.
    if (!override && !chatThemeAvailability(conv, convId).has(theme)) throw new HttpError(403, 'Not everyone in this chat has unlocked that theme yet');
  }
  const name = db.prepare('SELECT display_name FROM users WHERE id = ?').get(me)?.display_name ?? 'Someone';
  return theme === null ? `${name} reset the chat theme` : `${name} changed the chat theme to ${THEMES.find((t) => t.id === theme).name}`;
}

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

// --- mark as unread (self only): the newest message from someone else counts as unread again. Never told to others. ---
router.post('/:id/unread', (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  requireMember(convId, me);
  db.prepare(`UPDATE conversation_members SET last_read_message_id = MIN(last_read_message_id, COALESCE((SELECT m.id - 1 FROM messages m
      WHERE m.conversation_id = ? AND m.user_id != ? AND m.deleted_at IS NULL AND m.kind = 'user' ORDER BY m.id DESC LIMIT 1), last_read_message_id))
    WHERE conversation_id = ? AND user_id = ?`).run(convId, me, convId, me);
  notifyMembers(req, convId, 'conversation:updated', [me]);
  res.json({ conversation: serializeConversation(convId, me) });
});

// --- mute (self only). Kept in sync with notify: muted <=> notify 'none'. ---
router.patch('/:id/mute', validate(muteSchema), (req, res) => {
  const me = req.user.id;
  const convId = parseId(req.params.id);
  requireMember(convId, me);
  const { muted } = req.body;
  const current = db.prepare('SELECT notify FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, me);
  const notify = muted ? 'none' : (current?.notify === 'none' ? 'all' : current?.notify ?? 'all');
  db.prepare('UPDATE conversation_members SET muted = ?, notify = ? WHERE conversation_id = ? AND user_id = ?')
    .run(muted ? 1 : 0, notify, convId, me);
  const io = req.app.get('io');
  if (io) emitToUser(io, me, 'conversation:updated', serializeConversation(convId, me));
  res.status(204).end();
});

// --- shared media: images, files (non-image attachments) or links (http(s) URLs in bodies). Newest first. ---
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
function extractUrls(body) {
  const out = [];
  for (const m of body.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?)\]}>]+$/, '');
    if (url.length > 2048) continue;
    try { new URL(url); } catch { continue; }
    out.push(url);
  }
  return [...new Set(out)];
}
const userById = db.prepare('SELECT * FROM users WHERE id = ?');

router.get('/:id/media', validate(mediaQuery, 'query'), (req, res) => {
  const convId = parseId(req.params.id);
  const me = req.user.id;
  requireMember(convId, me);
  const { kind, before, limit } = req.query;

  const kindSql = kind === 'images'
    ? "m.attachment_url IS NOT NULL AND m.attachment_type LIKE 'image/%'"
    : kind === 'files'
      ? "m.attachment_url IS NOT NULL AND (m.attachment_type IS NULL OR m.attachment_type NOT LIKE 'image/%')"
      : "(m.body LIKE '%http://%' OR m.body LIKE '%https://%')";
  // Hidden (moderated) messages are only visible to their author and site admins.
  const siteAdmin = isSiteAdmin(req.user);
  const visibleSql = siteAdmin ? '' : ' AND (m.hidden_at IS NULL OR m.user_id = ?)';
  const BATCH = 50;
  const fetchBatch = (cursor) => {
    const params = [convId];
    if (!siteAdmin) params.push(me);
    const cursorSql = cursor != null ? ' AND m.id < ?' : '';
    if (cursor != null) params.push(cursor);
    return db.prepare(`SELECT m.* FROM messages m WHERE m.conversation_id = ? AND m.deleted_at IS NULL AND ${kindSql}${visibleSql}${cursorSql}
      ORDER BY m.id DESC LIMIT ${BATCH}`).all(...params);
  };

  const items = [];
  let hasMore = false;
  let cursor = before ?? null;
  let stop = false;
  while (!stop) {
    const rows = fetchBatch(cursor);
    if (rows.length === 0) break;
    for (const r of rows) {
      const made = kind === 'links'
        ? extractUrls(r.body ?? '').map((url) => ({ url, attachment: null }))
        : [{ attachment: { url: r.attachment_url, name: r.attachment_name, type: r.attachment_type } }];
      if (made.length === 0) continue;
      // Pages end on message boundaries so a message's links are never split across pages.
      if (items.length >= limit) { hasMore = true; stop = true; break; }
      const author = toPublicUser(userById.get(r.user_id));
      for (const m of made) {
        items.push({
          messageId: r.id,
          attachment: m.attachment,
          ...(kind === 'links' ? { url: m.url } : {}),
          createdAt: r.created_at,
          author,
        });
      }
    }
    cursor = rows[rows.length - 1].id;
    if (rows.length < BATCH) break;
  }
  res.json({ items, hasMore });
});

export default router;
