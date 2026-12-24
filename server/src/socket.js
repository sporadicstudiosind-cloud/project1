import { attachVoice } from './voice.js';
import { db } from './db.js';
import { COOKIE_NAME, parseCookie, verifyToken, tokenMatchesUser } from './security.js';
import { can } from './permissions.js';
import { bannedDevice, noteBlockedAttempt, DEVICE_COOKIE } from './devices.js'; // ---- device ban ----
import { spectateBlock, spectateLogged, isMemberOf } from './spectate.js'; // ---- spectate ----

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
  emitToSpectators(io, conversationId, event, payload);
}

// ---- spectate ---- (see spectate.js) convId -> Map(socketId -> {userId, role}). In memory only: a socket that
// reconnects must join again, which re-checks the permission. One spectated conversation per socket.
const spectators = new Map();

/**
 * Sends a conversation event to the sockets spectating it. `payload` is the event data, or a function (viewer) -> data
 * for viewer-specific copies (called once per spectating user, never per socket).
 */
export function emitToSpectators(io, conversationId, event, payload) {
  const watchers = io ? spectators.get(Number(conversationId)) : null;
  if (!watchers?.size) return;
  const copies = new Map();
  for (const [socketId, viewer] of watchers) {
    if (typeof payload === 'function' && !copies.has(viewer.userId)) {
      try { copies.set(viewer.userId, payload({ id: viewer.userId, role: viewer.role })); } catch { copies.set(viewer.userId, null); }
    }
    const data = typeof payload === 'function' ? copies.get(viewer.userId) : payload;
    if (data != null) io.to(socketId).emit(event, data);
  }
}
/** Ids of the users spectating a conversation right now (tests and the system view). */
export const spectatorIds = (conversationId) => [...new Set([...(spectators.get(Number(conversationId))?.values() ?? [])].map((v) => v.userId))];

function stopSpectating(io, socketId, conversationId, error) {
  const watchers = spectators.get(conversationId);
  if (!watchers?.delete(socketId)) return;
  if (!watchers.size) spectators.delete(conversationId);
  const socket = io?.sockets?.sockets?.get(socketId);
  if (socket?.data?.spectating === conversationId) socket.data.spectating = null;
  if (error) io?.to(socketId).emit('spectate:status', { conversationId, active: false, error });
}
/**
 * Re-checks spectators after a role, permission or setting change (all of them, or only `userId`'s sockets) and ends
 * every session that is no longer allowed: the permission or the owner's switch is gone, or the user became a member.
 */
export function resyncSpectators(io, userId) {
  if (!io) return;
  const verdict = new Map();
  for (const [convId, watchers] of [...spectators]) {
    for (const [socketId, viewer] of [...watchers]) {
      if (userId != null && viewer.userId !== Number(userId)) continue;
      if (!verdict.has(viewer.userId)) {
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(viewer.userId);
        verdict.set(viewer.userId, row ? spectateBlock(row) : 'Account not found');
        if (row) viewer.role = row.role;
      }
      const error = verdict.get(viewer.userId) ?? (isMemberOf(convId, viewer.userId) ? 'You are a member of this conversation' : null);
      if (error) stopSpectating(io, socketId, convId, error);
    }
  }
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
    for (const c of db.prepare(`SELECT c.id, EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = ?) AS member
      FROM conversations c WHERE c.global_kind IN ('court', 'mods')`).all(userId)) room[c.member ? 'socketsJoin' : 'socketsLeave'](`conv:${c.id}`);
    resyncSpectators(io, userId); // ---- spectate ----
  } catch {
    // presence/room bookkeeping only; a stale membership is corrected on the next sync or reconnect
  }
}
/** Re-syncs every staff account (used after role_permissions changes). */
export function syncStaffRooms(io) {
  if (!io) return;
  for (const { id } of db.prepare("SELECT id FROM users WHERE role != 'user'").all()) syncStaffRoom(io, id);
  resyncSpectators(io); // ---- spectate ---- custom-role holders are not in the loop above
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

    attachVoice(io, socket, userId); // ---- voice ----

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

    // ---- spectate ---- spectate:join {conversationId} / spectate:leave {conversationId}; answered with spectate:status.
    socket.on('spectate:join', (payload) => {
      const conversationId = Number(payload?.conversationId);
      const reply = (active, error) => socket.emit('spectate:status', { conversationId, active, ...(error ? { error } : {}) });
      try {
        if (!Number.isInteger(conversationId) || conversationId <= 0) return reply(false, 'Invalid conversation');
        const me = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
        const blocked = spectateBlock(me);
        if (blocked) return reply(false, blocked);
        if (!db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(conversationId)) return reply(false, 'Conversation not found');
        if (isMemberOf(conversationId, userId)) return reply(false, 'You are a member of this conversation');
        if (!spectateLogged(userId, conversationId)) return reply(false, 'Open the conversation from the admin console first');
        if (socket.data.spectating && socket.data.spectating !== conversationId) stopSpectating(io, socket.id, socket.data.spectating);
        if (!spectators.has(conversationId)) spectators.set(conversationId, new Map());
        spectators.get(conversationId).set(socket.id, { userId, role: me.role });
        socket.data.spectating = conversationId;
        reply(true);
      } catch {
        reply(false, 'Could not start spectating');
      }
    });
    socket.on('spectate:leave', (payload) => {
      const conversationId = Number(payload?.conversationId ?? socket.data.spectating);
      if (Number.isInteger(conversationId)) stopSpectating(io, socket.id, conversationId);
      socket.emit('spectate:status', { conversationId, active: false });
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
      if (socket.data.spectating) stopSpectating(io, socket.id, socket.data.spectating); // ---- spectate ----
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
