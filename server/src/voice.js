import { db } from './db.js';
import { emitMessageToMembers } from './serialize.js';

const now = () => Date.now();

// Voice calls, mirroring worker/src/voice.ts + the hub. Who is in a call is kept on the sockets (socket.data.call).
// Relay: TURN_KEY_ID / TURN_KEY_TOKEN. VOICE_DIRECT=1 (tests only) skips the relay, which would show peers' addresses.
export const CALL_MAX = 8;
/** Everyone sends sound to everyone, so a phone's battery and data only keep up in a small call. */
export const CALL_MAX_PHONE = 3;
/** Why this device cannot join a call that already has `count` people, or null. One phone in the call keeps it small. */
export function callFull(count, phoneIn, onPhone) {
  if (count < (phoneIn || onPhone ? CALL_MAX_PHONE : CALL_MAX)) return null;
  if (onPhone) return `Phones can only join calls of up to ${CALL_MAX_PHONE} people. Use a computer for bigger ones.`;
  return phoneIn ? `Someone here is on a phone, so this call holds ${CALL_MAX_PHONE} people` : `This call is full (${CALL_MAX} people)`;
}
const direct = () => process.env.VOICE_DIRECT === '1';
export const voiceConfigured = () => direct() || !!(process.env.TURN_KEY_ID && process.env.TURN_KEY_TOKEN);

const check = db.prepare(`SELECT u.role, u.banned_at, u.suspended_until, u.name_held_at, c.type, c.is_global,
    EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = ?2 AND user_id = ?1) AS member,
    (c.type = 'dm' AND EXISTS (SELECT 1 FROM conversation_members o JOIN blocks b
      ON (b.blocker_id = ?1 AND b.blocked_id = o.user_id) OR (b.blocker_id = o.user_id AND b.blocked_id = ?1)
      WHERE o.conversation_id = ?2 AND o.user_id != ?1)) AS blocked
  FROM users u JOIN conversations c ON c.id = ?2 WHERE u.id = ?1`);
export function voiceBlock(userId, convId) {
  const r = check.get(userId, convId);
  if (!r || !r.member || r.banned_at) return 'You are not in this chat';
  if (r.is_global) return 'Calls are only for DMs and groups';
  if (r.suspended_until && r.suspended_until > now()) return 'You cannot join calls while your account is suspended';
  if (r.name_held_at != null) return 'You cannot join calls until your name is approved';
  if (r.blocked) return 'You cannot call this person';
  return null;
}
async function relayServers() {
  if (direct()) return [];
  if (!voiceConfigured()) return null;
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${process.env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { authorization: `Bearer ${process.env.TURN_KEY_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 7800 }),
    });
    if (!res.ok) return null;
    const { iceServers } = await res.json();
    const list = iceServers.map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => /^turns?:/.test(u)) })).filter((s) => s.urls.length);
    return list.length ? list : null;
  } catch { return null; }
}

const members = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?');
const logged = new Map();
export function attachVoice(io, socket, userId) {
  const inCall = (convId) => [...io.sockets.sockets.values()].filter((s) => s.data.call === convId);
  const users = (convId) => [...new Set(inCall(convId).map((s) => s.data.userId))];
  const hasPhone = (convId) => inCall(convId).some((s) => s.data.callPhone);
  const announce = (convId) => {
    const ids = members.all(convId).map((m) => m.user_id);
    for (const id of ids) io.to('user:' + id).emit('call:state', { conversationId: convId, users: users(convId), phone: hasPhone(convId) });
    return ids;
  };
  const leave = (s, reason) => {
    const convId = s.data.call;
    if (!convId) return;
    s.data.call = null;
    if (reason) s.emit('call:ended', { conversationId: convId, reason });
    announce(convId);
  };
  socket.on('call:join', async (data) => {
    const conversationId = Number(data?.conversationId);
    const fail = (reason) => socket.emit('call:ended', { conversationId, reason });
    if (!Number.isInteger(conversationId) || conversationId <= 0) return fail('Invalid chat');
    const blocked = voiceBlock(userId, conversationId);
    if (blocked) return fail(blocked);
    const iceServers = await relayServers();
    if (!iceServers) return fail('Voice calls are not available right now');
    if (!socket.connected) return;
    for (const s of io.sockets.sockets.values()) if (s !== socket && s.data.userId === userId) leave(s, 'You joined from another tab');
    leave(socket);
    const peers = users(conversationId).filter((id) => id !== userId);
    const full = callFull(peers.length, hasPhone(conversationId), data?.phone === true);
    if (full) return fail(full);
    socket.data.call = conversationId;
    socket.data.callPhone = data?.phone === true;
    socket.emit('call:joined', { conversationId, iceServers, peers, ...(direct() ? { direct: true } : {}) });
    const ids = announce(conversationId);
    if (peers.length || data?.rejoin) return;
    if (ids.length === 2) for (const id of ids) if (id !== userId) io.to('user:' + id).emit('call:ring', { conversationId, from: userId });
    if (now() - (logged.get(conversationId) ?? 0) < 60_000) return;
    logged.set(conversationId, now());
    const name = db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId)?.display_name ?? 'Someone';
    const id = Number(db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')").run(conversationId, userId, `${name} started a voice call`, now()).lastInsertRowid);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), conversationId);
    emitMessageToMembers(io, conversationId, 'message:new', id);
  });
  socket.on('call:leave', () => leave(socket));
  socket.on('call:signal', (data) => {
    const convId = socket.data.call;
    const to = Number(data?.to);
    if (!convId || !to || to === userId) return;
    const d = data.description, c = data.candidate;
    const payload = { conversationId: convId, from: userId };
    if (d && (d.type === 'offer' || d.type === 'answer') && typeof d.sdp === 'string' && d.sdp.length < 16_000) payload.description = { type: d.type, sdp: d.sdp };
    else if (c && typeof c.candidate === 'string' && c.candidate.length < 1000) payload.candidate = { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null };
    else return;
    for (const s of inCall(convId)) if (s.data.userId === to) s.emit('call:signal', payload);
  });
  socket.on('call:beat', () => {
    if (!socket.data.call) return socket.emit('call:ended', { conversationId: null, reason: 'The call ended' });
    const blocked = voiceBlock(userId, socket.data.call);
    if (blocked) leave(socket, blocked);
  });
  socket.on('call:sync', () => {
    const active = {};
    const phones = [];
    for (const id of new Set([...io.sockets.sockets.values()].map((s) => s.data.call).filter(Boolean))) {
      if (members.all(id).some((m) => m.user_id === userId)) { active[id] = users(id); if (hasPhone(id)) phones.push(id); }
    }
    socket.emit('call:list', { active, phones });
  });
  socket.on('disconnect', () => leave(socket));
}
