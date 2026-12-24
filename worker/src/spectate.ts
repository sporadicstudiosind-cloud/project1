import type { Env } from './env';
import { first, now } from './db';
import { effectivePermissions } from './permissions';
import { audit, getAllSettings, type Settings } from './settings';
import { crCol } from './custom-roles';

// Live spectating (port of server/src/spectate.js): staff with spectate_conversations watch a conversation they are
// not in, read-only and unseen.
//   1. GET /api/admin/conversations/:id/spectate (routes/admin-conversations.ts) checks the permission and the owner's
//      spectating_enabled switch, refuses members (409), writes the throttled conversation.spectate audit row and
//      returns the conversation plus its newest messages.
//   2. The client sends {"event":"spectate:join","data":{conversationId}} on its WebSocket. ChatHub (hub.ts) re-checks
//      the permission and that the audit row exists within the hour (3 small D1 reads, once per join), then stores the
//      conversation id in that socket's attachment and in an in-memory index. It answers spectate:status.
//   3. Fan-out costs no D1 at all: ChatHub.send forwards conversation events (message:new/updated/replies/votes and
//      read/delivered receipts) to the sockets in the index for the event's conversation. Per-member payload maps
//      carry a SPECTATOR_KEY copy (staff view, no personal flags) built in the same serialization pass.
//   4. Role/permission changes (ChatHub.setStaff) end those users' sessions with recheck: true, so the client re-opens
//      through step 1, which re-checks everything; turning spectating_enabled off ends every non-owner session.
//      A reconnect is a new socket with no attachment, so it must join again.

export const SPECTATE_ACTION = 'conversation.spectate';
export const SPECTATE_THROTTLE_MS = 60 * 60 * 1000;
/** perUser key for the spectators' copy of a per-member payload (user id 0 never exists). */
export const SPECTATOR_KEY = 0;

/** Why this user may not spectate (the error shown), or null when they may. The owner ignores the switch. */
export function spectateBlock(user: { role: string } | null | undefined, perms: string[], s: Pick<Settings, 'spectating_enabled'>): string | null {
  if (!user) return 'Not signed in';
  if (!perms.includes('spectate_conversations')) return 'Needs the Spectate conversations live permission';
  if (user.role !== 'owner' && s.spectating_enabled === false) return 'Live spectating is turned off';
  return null;
}

/** Writes the conversation.spectate audit row unless the same one was written in the last hour (the viewGate rule). */
export async function auditSpectate(env: Env, adminId: number, convId: number, details: Record<string, unknown>) {
  const seen = await first(env.DB, `SELECT 1 AS x FROM audit_log WHERE target_type = 'conversation' AND target_id = ? AND created_at > ?
    AND admin_id = ? AND action = ? AND details = ? LIMIT 1`, convId, now() - SPECTATE_THROTTLE_MS, adminId, SPECTATE_ACTION, JSON.stringify(details));
  if (!seen) await audit(env, adminId, SPECTATE_ACTION, 'conversation', convId, details);
}

/**
 * The hub's join check (ChatHub.onSpectateJoin): three reads. Returns null when the user may watch this conversation
 * live now, else the error for spectate:status.
 */
export async function spectateJoinCheck(env: Env, userId: number, convId: number): Promise<string | null> {
  const [s, user, conv] = await Promise.all([
    getAllSettings(env),
    first<any>(env.DB, `SELECT u.id, u.role, u.banned_at, u.powers_frozen_at, u.lent_json, ${crCol('u')} FROM users u WHERE u.id = ?`, userId),
    first<{ member: number; opened: number }>(env.DB, `SELECT
        EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = ?1) AS member,
        EXISTS (SELECT 1 FROM audit_log WHERE target_type = 'conversation' AND target_id = c.id AND admin_id = ?1
          AND action = ?2 AND created_at > ?3) AS opened
      FROM conversations c WHERE c.id = ?4`, userId, SPECTATE_ACTION, now() - SPECTATE_THROTTLE_MS, convId),
  ]);
  if (!user || user.banned_at) return 'Not signed in';
  const blocked = spectateBlock(user, effectivePermissions(user.role, s.role_permissions, user), s);
  if (blocked) return blocked;
  if (!conv) return 'Conversation not found';
  if (conv.member) return 'You are a member of this conversation';
  if (!conv.opened) return 'Open the conversation from the admin console first';
  return null;
}

/**
 * The spectators' copy of a message from its full (admin-view) serialization: hidden bodies stay visible (spectators
 * are staff), and the personal per-viewer fields are those of someone who never starred, saved or voted.
 */
export function spectatorCopy(full: any): any {
  if (!full) return full;
  return {
    ...full,
    starred: false,
    bookmarked: false,
    votes: full.votes ? { ...full.votes, mine: 0 } : full.votes,
    poll: full.poll ? { ...full.poll, options: full.poll.options.map((o: any) => ({ ...o, mine: false })) } : full.poll,
  };
}
