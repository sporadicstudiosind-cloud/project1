import { db, isStaffChannel } from './db.js';
import { isOnline, emitToUser, emitToSpectators } from './socket.js';
import { effectivePermissions, basePermissions, isSiteAdmin } from './permissions.js';
import { parsePrefs } from './prefs.js'; // ---- prefs ----
import { publicCosmetics } from './cosmetics.js';
import { publicCustomRoles, messageMaxFor, uploadMaxFor } from './custom-roles.js';

/** Custom status, or null when unset or expired. */
export function customStatusOf(u, nowMs = Date.now()) {
  const text = u.status_text ?? '';
  const emoji = u.status_emoji ?? '';
  if (!text && !emoji) return null;
  const expiresAt = u.status_expires_at ?? null;
  if (expiresAt != null && expiresAt <= nowMs) return null;
  return { text, emoji, expiresAt };
}

/** Shown to everyone else for a name-held account (see name-holds.js): no name, handle, bio, avatar or presence. */
export const HIDDEN_USER_NAME = 'Hidden user';
export const isNameHeld = (u) => u?.name_held_at != null;
function hiddenUser(u) {
  return {
    id: u.id, username: '', displayName: HIDDEN_USER_NAME, bio: '', avatarColor: '#64748b', avatarUrl: null,
    status: 'offline', lastSeen: null, online: false, role: u.role ?? 'user', customStatus: null, bannerColor: null,
    customRoles: [], nameColor: null, nameHidden: true,
  };
}

// ---- account purge ---- Author of a reply placeholder (account-purge.js): the message of a deleted account that
// someone replied to stays as an empty, deleted row with no user, so the reply's quote still resolves.
export const DELETED_ACCOUNT_NAME = 'Deleted account';
export const deletedAuthor = () => ({
  id: 0, username: '', displayName: DELETED_ACCOUNT_NAME, bio: '', avatarColor: '#64748b', avatarUrl: null,
  status: 'offline', lastSeen: null, online: false, role: 'user', customStatus: null, bannerColor: null,
  customRoles: [], nameColor: null,
});

/** `reveal`: the account itself and staff views (admin panel) see the real name of a name-held account. */
/** A role's name colour wins over one bought in the shop. */
const withNameColor = (roles, u) => ({ ...roles, nameColor: roles.nameColor ?? u.name_color ?? null });
export function toPublicUser(u, { reveal = false } = {}) {
  if (!u) return null;
  if (isNameHeld(u) && !reveal) return hiddenUser(u);
  return {
    id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, avatarColor: u.avatar_color,
    avatarUrl: u.avatar_url ?? null, status: u.status === 'invisible' ? 'offline' : u.status,
    lastSeen: u.status === 'invisible' ? null : (u.last_seen ?? null), online: u.status !== 'invisible' && isOnline(u.id),
    role: u.role ?? 'user', customStatus: customStatusOf(u),
    bannerColor: u.banner_color ?? null, // ---- prefs ----
    ...publicCosmetics(u), // title, bubbleColor, sendFx (shop)
    pfpEffect: u.pfp_effect ?? null, // avatar effect: bought with invite credits
    ...withNameColor(publicCustomRoles(u.id), u), // customRoles (badges, highest first) + nameColor
  };
}
export const toMe = (u) => ({
  ...toPublicUser(u, { reveal: true }), status: u.status, createdAt: u.created_at,
  // Name holds/locks: nameHeld = hidden until renamed (see name-holds.js); nameLocked = staff locked the name.
  nameHeld: isNameHeld(u), nameLocked: !!u.name_locked,
  suspendedUntil: u.suspended_until && u.suspended_until > Date.now() ? u.suspended_until : null,
  strikes: u.strikes ?? 0, readReceipts: u.read_receipts !== 0, discoverable: u.discoverable !== 0, theme: u.theme ?? null,
  permissions: effectivePermissions(u),
  basePermissions: basePermissions(u), // base role only (no custom roles): e.g. file deletes need it
  prefs: parsePrefs(u.prefs), // ---- prefs ----
  limits: { messageMax: messageMaxFor(u), uploadMax: uploadMaxFor(u) }, // raised by custom-role perks
});
/** Owner or admin: sees hidden message bodies and the flag id on messages. */
export const isAdmin = (viewer) => isSiteAdmin(viewer);

/**
 * Pushes one user's public profile (role, name, handle...) to everyone who shares a conversation with them,
 * the user included, as `user:updated`.
 */
export function broadcastUserUpdated(io, userId) {
  if (!io) return;
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row) return;
  const payload = toPublicUser(row);
  const ids = new Set([userId]);
  for (const r of db.prepare(`SELECT DISTINCT b.user_id AS id FROM conversation_members a
    JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`).all(userId)) ids.add(r.id);
  const own = isNameHeld(row) ? toPublicUser(row, { reveal: true }) : payload; // a held account sees its own name
  for (const id of ids) emitToUser(io, id, 'user:updated', id === userId ? own : payload);
}
const userById = db.prepare('SELECT * FROM users WHERE id = ?');
const starredByViewer = db.prepare('SELECT 1 AS hit FROM stars WHERE user_id = ? AND message_id = ?');
const bookmarkedByViewer = db.prepare('SELECT 1 AS hit FROM bookmarks WHERE user_id = ? AND message_id = ?');
// Deleted replies do not count (the replies sheet hides them too).
const replyCountOf = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE reply_to_id = ? AND deleted_at IS NULL');
const memberViewers = db.prepare(`SELECT cm.user_id AS id, u.role AS role FROM conversation_members cm
  JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`);
const messageRowById = db.prepare('SELECT * FROM messages WHERE id = ?');
// ---- algo ---- Suggestion box votes: counts by aggregate, plus the viewer's own vote.
const votesOf = db.prepare(`SELECT COALESCE(SUM(value = 1), 0) AS up, COALESCE(SUM(value = -1), 0) AS down,
  MAX(CASE WHEN user_id = ? THEN value END) AS mine FROM suggestion_votes WHERE message_id = ?`);
/** {up, down, mine (1 | -1 | 0)} when the message has votes, else undefined (the client reads that as no votes). */
function serializeVotes(m, viewerId) {
  if (m.deleted_at != null) return undefined;
  const v = votesOf.get(viewerId ?? 0, m.id);
  if (!v || (v.up === 0 && v.down === 0)) return undefined;
  return { up: Number(v.up), down: Number(v.down), mine: Number(v.mine ?? 0) };
}

function serializePoll(messageId, viewerId) {
  const p = db.prepare('SELECT * FROM polls WHERE message_id = ?').get(messageId);
  if (!p) return null;
  const options = db.prepare('SELECT * FROM poll_options WHERE message_id = ? ORDER BY position').all(messageId);
  const votes = db.prepare(`SELECT v.option_id, v.user_id FROM poll_votes v JOIN poll_options o ON o.id = v.option_id
    WHERE o.message_id = ?`).all(messageId);
  const voters = new Set(votes.map((v) => v.user_id));
  // ---- emoji ---- quiz: the answer is only revealed to viewers who have voted
  let quiz = null;
  if (p.quiz_correct != null) {
    quiz = { answered: voters.has(viewerId) };
    if (quiz.answered) {
      quiz.correctOptionIndex = p.quiz_correct;
      quiz.correctOptionId = options[p.quiz_correct]?.id ?? null;
      if (p.quiz_explanation) quiz.explanation = p.quiz_explanation;
    }
  }
  return {
    quiz,
    question: p.question, multiple: !!p.multiple, anonymous: !!p.anonymous, closed: p.closed_at != null, totalVoters: voters.size,
    options: options.map((o) => {
      const ids = votes.filter((v) => v.option_id === o.id).map((v) => v.user_id);
      return { id: o.id, text: o.text, votes: ids.length, voterIds: p.anonymous ? [] : ids, mine: ids.includes(viewerId) };
    }),
  };
}

/**
 * Serialize a message for a viewer ({id, role} or null = generic room broadcast, treated as non-admin).
 * Hidden (moderated) messages are blanked for non-admins.
 */
export function serializeMessageRow(m, viewer = null) {
  const hidden = m.hidden_at != null;
  const admin = isAdmin(viewer);
  const blank = m.deleted_at != null || (hidden && !admin && viewer?.id !== m.user_id);
  const deleted = m.deleted_at != null;
  let replyTo = null;
  if (m.reply_to_id) {
    const r = db.prepare('SELECT id, body, user_id, deleted_at, hidden_at, attachment_url FROM messages WHERE id = ?').get(m.reply_to_id);
    if (r) { const a = userById.get(r.user_id); replyTo = { id: r.id, body: r.deleted_at || (r.hidden_at != null && !admin && viewer?.id !== r.user_id) ? '' : r.body, deleted: r.deleted_at != null, hasAttachment: !!r.attachment_url && r.deleted_at == null, author: { id: a?.id ?? 0, displayName: a ? (isNameHeld(a) ? HIDDEN_USER_NAME : a.display_name) : 'Deleted user' } }; }
  }
  const rx = db.prepare('SELECT emoji, user_id FROM reactions WHERE message_id = ? ORDER BY created_at').all(m.id);
  const map = new Map();
  for (const r of rx) { if (!map.has(r.emoji)) map.set(r.emoji, []); map.get(r.emoji).push(r.user_id); }
  return {
    id: m.id, conversationId: m.conversation_id, userId: m.user_id, author: toPublicUser(userById.get(m.user_id)) ?? (m.user_id == null && m.kind !== 'system' ? deletedAuthor() : null),
    body: blank ? '' : m.body, replyTo,
    attachment: !blank && m.attachment_url ? { url: m.attachment_url, name: m.attachment_name, type: m.attachment_type } : null,
    createdAt: m.created_at, editedAt: m.edited_at ?? null, deleted,
    reactions: [...map].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds })),
    kind: m.kind ?? 'user',
    command: m.command ?? null, // ---- chatfx ----
    moderation: {
      status: m.moderation_status ?? null, hidden,
      ...(admin ? { flagId: db.prepare('SELECT id FROM moderation_flags WHERE message_id = ? ORDER BY id DESC LIMIT 1').get(m.id)?.id ?? null } : {}),
    },
    mentions: db.prepare('SELECT user_id FROM message_mentions WHERE message_id = ?').all(m.id).map((r) => r.user_id),
    poll: blank ? null : serializePoll(m.id, viewer?.id ?? 0),
    pinned: m.pinned_at != null ? { at: m.pinned_at, by: m.pinned_by } : null,
    forwarded: m.forwarded_from_id != null,
    clientId: m.client_id ?? null,
    fx: m.fx ?? null,
    starred: !!viewer?.id && !!starredByViewer.get(viewer.id, m.id),
    bookmarked: !!viewer?.id && !!bookmarkedByViewer.get(viewer.id, m.id),
    replyCount: replyCountOf.get(m.id).n,
    votes: serializeVotes(m, viewer?.id), // ---- algo ----
  };
}
/**
 * Emits a message event to each member of the conversation, serialized for that member (starred, poll.mine,
 * moderation fields). Goes to the per-user rooms, so every tab of every member gets the right payload.
 */
export function emitMessageToMembers(io, convId, event, messageId) {
  if (!io) return;
  const row = messageRowById.get(messageId);
  if (!row) return;
  for (const viewer of memberViewers.all(convId)) {
    emitToUser(io, viewer.id, event, serializeMessageRow(row, viewer));
  }
  emitToSpectators(io, convId, event, (viewer) => serializeMessageRow(row, viewer)); // ---- spectate ----
}
export function serializeMessage(id, viewer = null) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  return m ? serializeMessageRow(m, viewer) : null;
}
export function serializeConversation(convId, viewerId) {
  const c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!c) return null;
  const members = db.prepare(`SELECT u.*, u.role AS user_role, cm.role, cm.nickname, cm.last_read_message_id, cm.last_delivered_message_id FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ? AND (? = 0 OR cm.user_id = ?) ORDER BY cm.joined_at`).all(convId, c.is_global && !isStaffChannel(c) ? 1 : 0, viewerId);
  const me = members.find((m) => m.id === viewerId);
  const last = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1').get(convId);
  const unread = me ? db.prepare(`SELECT COUNT(*) n FROM messages WHERE conversation_id = ? AND id > ? AND user_id != ? AND deleted_at IS NULL AND kind = 'user'`)
    .get(convId, me.last_read_message_id, viewerId).n : 0;
  const mine = db.prepare('SELECT notify, pinned, archived, folder_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, viewerId);
  const notify = mine?.notify ?? 'all';
  const viewer = db.prepare('SELECT id, role, read_receipts FROM users WHERE id = ?').get(viewerId);
  // WhatsApp semantics: if I disabled read receipts I can't see others'; others who disabled theirs report 0.
  const showReads = viewer?.read_receipts !== 0;
  return {
    id: c.id, type: c.type, name: c.name, topic: c.topic, avatarUrl: c.avatar_url ?? null, createdBy: c.created_by, createdAt: c.created_at, updatedAt: c.updated_at,
    slowModeSeconds: c.slow_mode_seconds ?? 0, isGlobal: !!c.is_global, globalKind: c.global_kind ?? null, theme: c.theme ?? null,
    members: (c.is_global && !isStaffChannel(c) ? [] : members).map((m) => ({
      ...toPublicUser(m), role: m.role, userRole: m.user_role, nickname: isNameHeld(m) ? null : (m.nickname ?? null),
      lastReadMessageId: m.id === viewerId || (showReads && m.read_receipts !== 0) ? m.last_read_message_id : 0,
      lastDeliveredMessageId: Math.max(m.last_delivered_message_id ?? 0, m.last_read_message_id ?? 0),
    })),
    lastMessage: last ? serializeMessageRow(last, viewer) : null, unreadCount: unread,
    notify, muted: notify === 'none', myRole: me?.role ?? null,
    pinned: !!mine?.pinned, archived: !!mine?.archived, folderId: mine?.folder_id ?? null,
    pinnedMessages: db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC LIMIT 3')
      .all(convId).map((pm) => serializeMessageRow(pm, viewer)),
  };
}
