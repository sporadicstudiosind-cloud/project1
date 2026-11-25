import { db, now } from './db.js';
import { isOnline } from './socket.js';
import { sendWebPush, vapidFromEnv } from './webpush.js';

const MAX_PER_MESSAGE = 40;
const PREVIEW_MAX = 120;

/** VAPID config, or null when push is disabled (keys missing). */
export const vapidConfig = (origin = '') => vapidFromEnv(process.env, origin);

const recipientRows = db.prepare(`
  SELECT s.id AS sub_id, s.user_id, s.endpoint, s.p256dh, s.auth, s.previews, cm.notify
  FROM conversation_members cm
  JOIN push_subscriptions s ON s.user_id = cm.user_id
  WHERE cm.conversation_id = ? AND cm.user_id != ? AND cm.notify != 'none' AND cm.muted = 0
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = cm.user_id AND b.blocked_id = ?)
    AND NOT EXISTS (SELECT 1 FROM users du WHERE du.id = cm.user_id AND du.status = 'dnd') -- Do not disturb: no pushes
  ORDER BY s.id LIMIT 400`);
const messageRow = db.prepare(`SELECT m.*, u.display_name AS sender_name, c.type AS conv_type, c.name AS conv_name
  FROM messages m LEFT JOIN users u ON u.id = m.user_id JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ?`);
const mentionedRows = db.prepare('SELECT user_id FROM message_mentions WHERE message_id = ?');
const deleteSub = db.prepare('DELETE FROM push_subscriptions WHERE id = ?');
const touchSub = db.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?');

function previewOf(m) {
  const body = (m.body || '').replace(/\s+/g, ' ').trim();
  if (body) return body.length > PREVIEW_MAX ? body.slice(0, PREVIEW_MAX - 1) + '…' : body;
  if (m.attachment_url) return /^https:\/\/static\.klipy\.com\//.test(m.attachment_url) ? 'Sent a GIF' : 'Sent a file';
  return 'New message';
}

/**
 * Pushes a new message to members who are offline, subscribed, not muted and have not blocked the sender.
 * Never throws. Callers should not await it in the request path (`void notifyNewMessage(...)`).
 * @returns {Promise<number>} pushes attempted
 */
export async function notifyNewMessage(messageId, { origin = '' } = {}) {
  try {
    const vapid = vapidConfig(origin);
    if (!vapid) return 0;
    const m = messageRow.get(messageId);
    if (!m || m.user_id == null || m.deleted_at != null || m.hidden_at != null) return 0;
    const rows = recipientRows.all(m.conversation_id, m.user_id, m.user_id);
    if (!rows.length) return 0;
    const mentioned = new Set(mentionedRows.all(messageId).map((r) => r.user_id));
    const generic = m.moderation_status != null && m.moderation_status !== 'clean';
    const preview = previewOf(m);
    const title = m.conv_type === 'group' ? `${m.sender_name || 'Someone'} in ${m.conv_name || 'a group'}` : (m.sender_name || 'New message');
    const targets = rows
      .filter((r) => !isOnline(r.user_id) && (r.notify === 'all' || (r.notify === 'mentions' && mentioned.has(r.user_id))))
      .slice(0, MAX_PER_MESSAGE);
    await Promise.all(targets.map(async (r) => {
      const payload = {
        title, body: r.previews && !generic ? preview : 'New message',
        conversationId: m.conversation_id, messageId, tag: `sillychat-conv-${m.conversation_id}`,
      };
      const res = await sendWebPush(r, payload, vapid);
      if (res.gone) deleteSub.run(r.sub_id);
      else if (res.status >= 200 && res.status < 300) touchSub.run(now(), r.sub_id);
    }));
    return targets.length;
  } catch (err) {
    console.warn('[push] notify failed:', err?.message);
    return 0;
  }
}
