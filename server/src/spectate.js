import { db, now } from './db.js';
import { can } from './permissions.js';
import { getSetting, audit } from './settings.js';

// Live spectating: staff with spectate_conversations watch a conversation they are not in, read-only and unseen.
// Mirrored in worker/src/spectate.ts. The flow:
//   1. GET /api/admin/conversations/:id/spectate (routes/admin-conversations.js) checks the permission and the owner's
//      spectating_enabled switch, refuses members (they open the chat normally), writes the conversation.spectate audit
//      row (at most one per admin, conversation and reason per hour, like view_conversation) and returns the
//      conversation plus its newest messages.
//   2. The client sends socket event spectate:join {conversationId}; socket.js re-checks the permission and that a
//      spectate audit row exists within the hour (so nobody watches live without being logged), then joins the socket
//      to the spectate fan-out. It answers with spectate:status {conversationId, active, error?}.
//   3. Message events for the conversation (new, updated/edited/deleted/reactions, replies, votes, read and delivered
//      receipts) are also sent to its spectators. Spectators never send typing, receipts or reactions: they are not
//      members, so every member-only endpoint and socket handler already refuses them, and nothing lists them.
//   4. Permission or setting changes re-check every spectator (resyncSpectators); a reconnect needs a new join.

export const SPECTATE_ACTION = 'conversation.spectate';
export const SPECTATE_THROTTLE_MS = 60 * 60 * 1000;

/** Why this user may not spectate (shown as the error), or null when they may. The owner ignores the switch. */
export function spectateBlock(user) {
  if (!user) return 'Not signed in';
  if (!can(user, 'spectate_conversations')) return 'Needs the Spectate conversations live permission';
  if (user.role !== 'owner' && getSetting('spectating_enabled') === false) return 'Live spectating is turned off';
  return null;
}
export const canSpectate = (user) => spectateBlock(user) === null;

export const isMemberOf = (convId, userId) =>
  !!db.prepare('SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId);

/** Writes the conversation.spectate audit row unless the same one was written in the last hour. */
export function auditSpectate(adminId, convId, details) {
  const seen = db.prepare(`SELECT 1 AS x FROM audit_log WHERE target_type = 'conversation' AND target_id = ? AND created_at > ?
    AND admin_id = ? AND action = ? AND details = ? LIMIT 1`)
    .get(convId, now() - SPECTATE_THROTTLE_MS, adminId, SPECTATE_ACTION, JSON.stringify(details));
  if (!seen) audit(adminId, SPECTATE_ACTION, 'conversation', convId, details);
}

/** True when the admin opened a spectate session on this conversation within the hour (an audit row exists). */
export const spectateLogged = (adminId, convId) => !!db.prepare(`SELECT 1 AS x FROM audit_log WHERE target_type = 'conversation'
  AND target_id = ? AND admin_id = ? AND action = ? AND created_at > ? LIMIT 1`).get(convId, adminId, SPECTATE_ACTION, now() - SPECTATE_THROTTLE_MS);
