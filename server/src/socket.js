import { db } from './db.js';
import { COOKIE_NAME, parseCookie, verifyToken, tokenMatchesUser } from './security.js';
import { can } from './permissions.js';
import { bannedDevice, noteBlockedAttempt, DEVICE_COOKIE } from './devices.js'; // ---- device ban ----

// userId -> number of live sockets for that user.
const connections = new Map();

export function isOnline(userId) {
  return (connections.get(Number(userId)) || 0) > 0;
}

/** Users with at least one live socket. */
export const onlineUserCount = () => [...connections.values()].filter((n) => n > 0).length;

export function emitToUser(io, userId, event, payload) {
  io?.to('user:' + userId).emit(event, payload);
}

export function emitToConversation(io, conversationId, event, payload) {
  io?.to('conv:' + conversationId).emit(event, payload);
}

/**
 * Keeps the user's sockets in the `staff` room exactly when they hold review_flags (moderation:flag goes there).
 * Called on role and permission changes, so already-connected staff join or leave without reconnecting.
 */
export function syncStaffRoom(io, userId) {
  if (!io) return;
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  try {
    const room = io.in('user:' + userId);
    if (row && can(row, 'review_flags')) room.socketsJoin('staff');
    else room.socketsLeave('staff');
  } catch {
    // presence/room bookkeeping only; a stale membership is corrected on the next sync or reconnect
  }
}
/** Re-syncs every staff account (used after role_permissions changes). */
export function syncStaffRooms(io) {
  if (!io) return;
  for (const { id } of db.prepare("SELECT id FROM users WHERE role != 'user'").all()) syncStaffRoom(io, id);
}

function conversationIdsFor(userId) {
  return db
    .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
    .all(userId)
    .map((r) => r.conversation_id);
}

// Users sharing at least one conversation with userId (excluding userId), with their status.
function relatedUsers(userId) {
  return db
    .prepare(`SELECT DISTINCT u.id AS id, u.status AS status
      FROM conversation_members me
      JOIN conversation_members other ON other.conversation_id = me.conversation_id
      JOIN users u ON u.id = other.user_id
      WHERE me.user_id = ? AND other.user_id != ? AND me.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`)
    .all(userId, userId);
}

function isMember(conversationId, userId) {
  return !!db
    .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(conversationId, userId);
}

function tokenFromSocket(socket) {
  const cookies = parseCookie(socket.handshake.headers?.cookie || '');
  return [cookies[COOKIE_NAME], socket.handshake.auth?.token].filter((t) => typeof t === 'string' && t);
}

export function attachSocket(io) {
  io.use((socket, next) => {
    try {
      let userId = null;
      for (const token of tokenFromSocket(socket)) {
        const claims = verifyToken(token);
        if (!claims) continue;
        const row = db.prepare('SELECT id, token_version FROM users WHERE id = ?').get(claims.sub);
        if (tokenMatchesUser(claims, row)) { userId = row.id; break; }
      }
      if (userId == null) return next(new Error('unauthorized'));
      // ---- device ban ----
      const devBan = bannedDevice([parseCookie(socket.handshake.headers?.cookie || '')[DEVICE_COOKIE]]);
      if (devBan) { noteBlockedAttempt(devBan, 'socket', userId); return next(new Error('device_blocked')); }
      socket.data.userId = userId;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
    try {
      socket.join('user:' + userId);
      const me0 = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      if (me0 && can(me0, 'review_flags')) socket.join('staff');
      for (const cid of conversationIdsFor(userId)) socket.join('conv:' + cid);

      const prev = connections.get(userId) || 0;
      connections.set(userId, prev + 1);
      if (prev === 0) {
        const me = db.prepare('SELECT status FROM users WHERE id = ?').get(userId);
        if (me && me.status !== 'invisible') {
          for (const r of relatedUsers(userId)) {
            emitToUser(io, r.id, 'presence', { userId, online: true, status: me.status });
          }
        }
      }
    } catch {
      // Connection stays usable even if bookkeeping fails; presence may be stale.
    }

    socket.on('typing', (payload) => {
      try {
        const conversationId = Number(payload?.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) return;
        if (!isMember(conversationId, userId)) return;
        const u = db.prepare('SELECT display_name, name_held_at FROM users WHERE id = ?').get(userId);
        if (u?.name_held_at != null) return; // name-held accounts are hidden and cannot take part
        socket.to('conv:' + conversationId).emit('typing', {
          conversationId,
          userId,
          displayName: u?.display_name ?? '',
          isTyping: !!payload.isTyping,
        });
      } catch {
        // ignore malformed typing payloads
      }
    });

    // Delivery receipt: the client tells us it received a message (not authored by it).
    socket.on('message:delivered', (payload) => {
      try {
        const conversationId = Number(payload?.conversationId);
        const messageId = Number(payload?.messageId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) return;
        if (!Number.isInteger(messageId) || messageId <= 0) return;
        if (!isMember(conversationId, userId)) return;
        const m = db.prepare('SELECT conversation_id, user_id FROM messages WHERE id = ?').get(messageId);
        if (!m || m.conversation_id !== conversationId || m.user_id === userId) return;
        const res = db.prepare(`UPDATE conversation_members SET last_delivered_message_id = MAX(last_delivered_message_id, ?)
          WHERE conversation_id = ? AND user_id = ? AND last_delivered_message_id < ?`)
          .run(messageId, conversationId, userId, messageId);
        if (res.changes > 0) {
          emitToConversation(io, conversationId, 'conversation:delivered', { conversationId, userId, messageId });
        }
      } catch {
        // ignore malformed delivery receipts
      }
    });

    socket.on('presence:refresh', (ack) => {
      let online = [];
      try {
        online = relatedUsers(userId)
          .filter((r) => r.status !== 'invisible' && isOnline(r.id))
          .map((r) => r.id);
      } catch {
        online = [];
      }
      if (typeof ack === 'function') ack({ online });
    });

    socket.on('disconnect', () => {
      try {
        const remaining = (connections.get(userId) || 0) - 1;
        if (remaining > 0) { connections.set(userId, remaining); return; }
        connections.delete(userId);
        const lastSeen = Date.now();
        db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(lastSeen, userId);
        const me = db.prepare('SELECT status FROM users WHERE id = ?').get(userId);
        if (me?.status === 'invisible') return; // invisible users never leak presence
        for (const r of relatedUsers(userId)) {
          emitToUser(io, r.id, 'presence', { userId, online: false, lastSeen });
        }
      } catch {
        // ignore
      }
    });
  });
}
