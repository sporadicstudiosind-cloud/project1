import type { Env } from './env';
import { all, batch, stmt } from './db';
import { sendWebPush, vapidFromEnv } from './webpush';

// Free plan: 50 subrequests per invocation (D1 queries and fetches both count), so a message pushes to at most 40
// subscriptions and uses 2 D1 statements (recipient lookup + one cleanup batch). Presence comes from the request's cached hub call.
export const MAX_PUSHES_PER_MESSAGE = 40;
const PREVIEW_MAX = 120;

export const vapidConfig = (env: Env, origin = '') => vapidFromEnv(env, origin);

export interface PushMessage {
  id: number; conversationId: number; senderId: number; senderName: string;
  convType: string; convName: string | null;
  body: string; attachmentUrl: string | null;
  moderationStatus: string | null; hidden: boolean;
  mentionedIds: number[]; onlineIds: Set<number>;
}

function previewOf(m: PushMessage) {
  const body = (m.body || '').replace(/\s+/g, ' ').trim();
  if (body) return body.length > PREVIEW_MAX ? body.slice(0, PREVIEW_MAX - 1) + '…' : body;
  if (m.attachmentUrl) return /^https:\/\/static\.klipy\.com\//.test(m.attachmentUrl) ? 'Sent a GIF' : 'Sent a file';
  return 'New message';
}

/** Pushes a new message to offline, subscribed, unmuted members who have not blocked the sender. Never throws. */
export async function notifyNewMessage(env: Env, m: PushMessage, origin = ''): Promise<number> {
  try {
    const vapid = vapidConfig(env, origin);
    if (!vapid || m.hidden) return 0;
    const subs = await all<{ id: number; endpoint: string; p256dh: string; auth: string; previews: number }>(env.DB,
      `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.previews
       FROM conversation_members cm JOIN push_subscriptions s ON s.user_id = cm.user_id
       WHERE cm.conversation_id = ? AND cm.user_id != ? AND cm.notify != 'none' AND cm.muted = 0
         AND (cm.notify = 'all' OR cm.user_id IN (SELECT value FROM json_each(?)))
         AND cm.user_id NOT IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = cm.user_id AND b.blocked_id = ?)
         AND NOT EXISTS (SELECT 1 FROM users du WHERE du.id = cm.user_id AND du.status = 'dnd')
       ORDER BY s.id LIMIT ?`,
      m.conversationId, m.senderId, JSON.stringify(m.mentionedIds), JSON.stringify([...m.onlineIds]), m.senderId, MAX_PUSHES_PER_MESSAGE);
    if (!subs.length) return 0;
    const generic = m.moderationStatus != null && m.moderationStatus !== 'clean';
    const preview = previewOf(m);
    const title = m.convType === 'group' ? `${m.senderName || 'Someone'} in ${m.convName || 'a group'}` : (m.senderName || 'New message');
    const dead: number[] = [];
    const ok: number[] = [];
    await Promise.all(subs.map(async (s) => {
      const res = await sendWebPush(s, {
        title, body: s.previews && !generic ? preview : 'New message',
        conversationId: m.conversationId, messageId: m.id, tag: `sillychat-conv-${m.conversationId}`,
      }, vapid);
      if (res.gone) dead.push(s.id);
      else if (res.status >= 200 && res.status < 300) ok.push(s.id);
    }));
    const stmts: D1PreparedStatement[] = [];
    if (dead.length) stmts.push(stmt(env.DB, 'DELETE FROM push_subscriptions WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(dead)));
    if (ok.length) stmts.push(stmt(env.DB, 'UPDATE push_subscriptions SET last_used_at = ? WHERE id IN (SELECT value FROM json_each(?))', Date.now(), JSON.stringify(ok)));
    if (stmts.length) await batch(env.DB, stmts);
    return subs.length;
  } catch (err) {
    console.warn('[push] notify failed:', (err as Error)?.message);
    return 0;
  }
}
