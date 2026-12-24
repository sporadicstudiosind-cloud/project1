import type { Env } from './env';
import { all, first, now, run } from './db';
import { getSite } from './site-control';
import { isStaff } from './permissions';

// Voice calls (1.7), deliberately small: DMs and groups of any size, up to 8 people in a call (3 when someone is on a phone). Audio goes browser to browser (WebRTC),
// always through Cloudflare's TURN relay so nobody in a call learns anyone's IP address. Nothing is recorded.
// The hub (hub.ts) keeps who is in which call on the sockets themselves; this file has the checks and the relay login.
export const CALL_MAX = 8;
/** Everyone sends sound to everyone, so a phone's battery and data only keep up in a small call. */
export const CALL_MAX_PHONE = 3;
/** Why this device cannot join a call that already has `count` people, or null. One phone in the call keeps it small. */
export function callFull(count: number, phoneIn: boolean, onPhone: boolean): string | null {
  if (count < (phoneIn || onPhone ? CALL_MAX_PHONE : CALL_MAX)) return null;
  if (onPhone) return `Phones can only join calls of up to ${CALL_MAX_PHONE} people. Use a computer for bigger ones.`;
  return phoneIn ? `Someone here is on a phone, so this call holds ${CALL_MAX_PHONE} people` : `This call is full (${CALL_MAX} people)`;
}
/** Relay logins outlive the client's 2 hour call limit by a little. */
const RELAY_TTL = 2 * 3600 + 600;

export const voiceConfigured = (env: Env) => !!(env.TURN_KEY_ID && env.TURN_KEY_TOKEN);

/** Why this user may not be in a call here, or null. Checked on joining and again on every heartbeat (30 s). */
export async function voiceBlock(env: Env, userId: number, convId: number): Promise<string | null> {
  const r = await first<any>(env.DB, `SELECT u.role, u.banned_at, u.suspended_until, u.name_held_at, c.type, c.is_global,
      EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = ?2 AND user_id = ?1) AS member,
      (c.type = 'dm' AND EXISTS (SELECT 1 FROM conversation_members o JOIN blocks b
        ON (b.blocker_id = ?1 AND b.blocked_id = o.user_id) OR (b.blocker_id = o.user_id AND b.blocked_id = ?1)
        WHERE o.conversation_id = ?2 AND o.user_id != ?1)) AS blocked
    FROM users u JOIN conversations c ON c.id = ?2 WHERE u.id = ?1`, userId, convId);
  if (!r || !r.member || r.banned_at) return 'You are not in this chat';
  if (r.is_global) return 'Calls are only for DMs and groups';
  if (r.suspended_until && r.suspended_until > now()) return 'You cannot join calls while your account is suspended';
  if (r.name_held_at != null) return 'You cannot join calls until your name is approved';
  if (r.blocked) return 'You cannot call this person';
  if (!isStaff(r.role)) {
    const site = await getSite(env);
    if (site.lockdown !== 'off' || site.killSwitches.calls || (r.type === 'dm' && site.killSwitches.dms)) return 'Calls are paused by staff right now';
  }
  return null;
}

/** Short-lived relay login for one user. Only turn: URLs are handed out: the client is relay-only. */
export async function relayServers(env: Env): Promise<unknown[] | null> {
  if (!voiceConfigured(env)) return null;
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { authorization: `Bearer ${env.TURN_KEY_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: RELAY_TTL }),
    });
    if (!res.ok) { console.warn('[voice] relay login failed', res.status); return null; }
    const { iceServers } = await res.json<{ iceServers: { urls: string | string[]; username?: string; credential?: string }[] }>();
    const list = iceServers.map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => /^turns?:/.test(u)) })).filter((s) => s.urls.length);
    return list.length ? list : null;
  } catch (err) { console.warn('[voice] relay login failed', (err as Error)?.message); return null; }
}

/** "X started a voice call" in the chat, so there is a record. Returns the message row and who can see it. */
export async function logCall(env: Env, userId: number, convId: number) {
  const t = now();
  const u = await first<{ display_name: string }>(env.DB, 'SELECT display_name FROM users WHERE id = ?', userId);
  await run(env.DB, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')", convId, userId, `${u?.display_name ?? 'Someone'} started a voice call`, t);
  await run(env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId);
  const row = await first<any>(env.DB, "SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = 'system' ORDER BY id DESC LIMIT 1", convId, userId);
  const viewers = await all<{ id: number; role: string }>(env.DB, 'SELECT u.id, u.role FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?', convId);
  return { row, viewers };
}
