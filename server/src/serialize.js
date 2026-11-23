import { db } from './db.js';
import { isOnline } from './socket.js';

export function toPublicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, avatarColor: u.avatar_color,
    avatarUrl: u.avatar_url ?? null, status: u.status === 'invisible' ? 'offline' : u.status,
    lastSeen: u.status === 'invisible' ? null : (u.last_seen ?? null), online: u.status !== 'invisible' && isOnline(u.id),
  };
}
export const toMe = (u) => ({ ...toPublicUser(u), status: u.status, createdAt: u.created_at });
const userById = db.prepare('SELECT * FROM users WHERE id = ?');

export function serializeMessageRow(m) {
  const deleted = m.deleted_at != null;
  let replyTo = null;
  if (m.reply_to_id) {
    const r = db.prepare('SELECT id, body, user_id, deleted_at FROM messages WHERE id = ?').get(m.reply_to_id);
    if (r) { const a = userById.get(r.user_id); replyTo = { id: r.id, body: r.deleted_at ? '' : r.body, author: { id: a?.id ?? 0, displayName: a?.display_name ?? 'Deleted user' } }; }
  }
  const rx = db.prepare('SELECT emoji, user_id FROM reactions WHERE message_id = ? ORDER BY created_at').all(m.id);
  const map = new Map();
  for (const r of rx) { if (!map.has(r.emoji)) map.set(r.emoji, []); map.get(r.emoji).push(r.user_id); }
  return {
    id: m.id, conversationId: m.conversation_id, userId: m.user_id, author: toPublicUser(userById.get(m.user_id)),
    body: deleted ? '' : m.body, replyTo,
    attachment: !deleted && m.attachment_url ? { url: m.attachment_url, name: m.attachment_name, type: m.attachment_type } : null,
    createdAt: m.created_at, editedAt: m.edited_at ?? null, deleted,
    reactions: [...map].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds })),
  };
}
export function serializeMessage(id) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  return m ? serializeMessageRow(m) : null;
}
export function serializeConversation(convId, viewerId) {
  const c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!c) return null;
  const members = db.prepare(`SELECT u.*, cm.role, cm.last_read_message_id FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ? ORDER BY cm.joined_at`).all(convId);
  const me = members.find((m) => m.id === viewerId);
  const last = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1').get(convId);
  const unread = me ? db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ? AND id > ? AND user_id != ? AND deleted_at IS NULL')
    .get(convId, me.last_read_message_id, viewerId).n : 0;
  const muted = db.prepare('SELECT muted FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, viewerId)?.muted;
  return {
    id: c.id, type: c.type, name: c.name, topic: c.topic, createdBy: c.created_by, createdAt: c.created_at, updatedAt: c.updated_at,
    members: members.map((m) => ({ ...toPublicUser(m), role: m.role, lastReadMessageId: m.last_read_message_id })),
    lastMessage: last ? serializeMessageRow(last) : null, unreadCount: unread, muted: !!muted, myRole: me?.role ?? null,
  };
}
