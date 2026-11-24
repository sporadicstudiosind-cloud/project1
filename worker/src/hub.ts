import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import { first, all, run } from './db';

// One global ChatHub Durable Object holds every client WebSocket (Hibernation API, so idle sockets cost nothing).
// Each socket is tagged `user:<id>` (+ `admins`). Routing is by user: the Worker resolves who should receive an
// event (e.g. a conversation's members from D1) and calls hub.send(userIds, event, data).
// Wire protocol (both directions): JSON text frames {"event": string, "data": any}.
// Client → server events handled here: typing, message:delivered, presence:refresh (reply event 'presence:list').

type Attachment = { userId: number; admin: boolean };

export class ChatHub extends DurableObject<Env> {
  /** Worker → hub: upgrade an authenticated request (userId verified by the Worker). */
  async fetch(request: Request): Promise<Response> {
    const userId = Number(request.headers.get('x-user-id'));
    const admin = request.headers.get('x-user-admin') === '1';
    if (!userId || request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 400 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const wasOnline = this.socketsOf(userId).length > 0;
    this.ctx.acceptWebSocket(server, admin ? [`user:${userId}`, 'admins'] : [`user:${userId}`]);
    server.serializeAttachment({ userId, admin } satisfies Attachment);
    if (!wasOnline) this.ctx.waitUntil(this.announcePresence(userId, true));
    return new Response(null, { status: 101, webSocket: client });
  }

  private socketsOf(userId: number) { return this.ctx.getWebSockets(`user:${userId}`); }
  private sendRaw(ws: WebSocket, frame: string) { try { ws.send(frame); } catch { /* closing */ } }

  // ---- RPC API used by the Worker ----

  /** Send an event to every socket of the given users. `perUser` overrides data per user id (viewer-specific payloads). */
  async send(userIds: number[], event: string, data: unknown, perUser?: Record<number, unknown>) {
    for (const id of new Set(userIds)) {
      const sockets = this.socketsOf(id);
      if (!sockets.length) continue;
      const frame = JSON.stringify({ event, data: perUser && id in perUser ? perUser[id] : data });
      for (const ws of sockets) this.sendRaw(ws, frame);
    }
  }
  async sendToAdmins(event: string, data: unknown) {
    const frame = JSON.stringify({ event, data });
    for (const ws of this.ctx.getWebSockets('admins')) this.sendRaw(ws, frame);
  }
  async broadcast(event: string, data: unknown) {
    const frame = JSON.stringify({ event, data });
    for (const ws of this.ctx.getWebSockets()) this.sendRaw(ws, frame);
  }
  /** Ids of users with at least one open socket. */
  async online(): Promise<number[]> {
    const ids = new Set<number>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.userId) ids.add(a.userId);
    }
    return [...ids];
  }
  /** Close every socket of a user (ban, password change, account deletion). */
  async disconnect(userId: number, reason = 'session ended') {
    for (const ws of this.socketsOf(userId)) { try { ws.close(4001, reason); } catch { /* ignore */ } }
  }

  // ---- client messages ----

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a || typeof message !== 'string' || message.length > 4096) return;
    let msg: { event?: string; data?: any };
    try { msg = JSON.parse(message); } catch { return; }
    try {
      if (msg.event === 'typing') await this.onTyping(a.userId, msg.data);
      else if (msg.event === 'message:delivered') await this.onDelivered(a.userId, msg.data);
      else if (msg.event === 'presence:refresh') {
        const related = await this.relatedUsers(a.userId);
        const online = new Set(await this.online());
        this.sendRaw(ws, JSON.stringify({ event: 'presence:list', data: { online: related.filter((r) => r.status !== 'invisible' && online.has(r.id)).map((r) => r.id) } }));
      } else if (msg.event === 'ping') this.sendRaw(ws, JSON.stringify({ event: 'pong', data: null }));
    } catch (err) {
      console.warn('[hub] message handling failed', (err as Error)?.message);
    }
  }
  async webSocketClose(ws: WebSocket) { await this.onSocketGone(ws); }
  async webSocketError(ws: WebSocket) { await this.onSocketGone(ws); }

  private async onSocketGone(ws: WebSocket) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    const remaining = this.socketsOf(a.userId).filter((s) => s !== ws && s.readyState === WebSocket.OPEN);
    if (remaining.length) return;
    const lastSeen = Date.now();
    await run(this.env.DB, 'UPDATE users SET last_seen = ? WHERE id = ?', lastSeen, a.userId);
    await this.announcePresence(a.userId, false, lastSeen);
  }

  private async relatedUsers(userId: number) {
    return all<{ id: number; status: string }>(this.env.DB, `SELECT DISTINCT u.id, u.status FROM conversation_members me
      JOIN conversation_members o ON o.conversation_id = me.conversation_id JOIN users u ON u.id = o.user_id
      WHERE me.user_id = ? AND o.user_id != ?`, userId, userId);
  }
  private async announcePresence(userId: number, online: boolean, lastSeen?: number) {
    const me = await first<{ status: string }>(this.env.DB, 'SELECT status FROM users WHERE id = ?', userId);
    if (!me || me.status === 'invisible') return;
    const related = await this.relatedUsers(userId);
    await this.send(related.map((r) => r.id), 'presence', online ? { userId, online: true, status: me.status } : { userId, online: false, lastSeen });
  }
  private async isMember(convId: number, userId: number) {
    return !!(await first(this.env.DB, 'SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, userId));
  }
  private async onTyping(userId: number, data: any) {
    const conversationId = Number(data?.conversationId);
    if (!Number.isInteger(conversationId) || conversationId <= 0 || !(await this.isMember(conversationId, userId))) return;
    const u = await first<{ display_name: string }>(this.env.DB, 'SELECT display_name FROM users WHERE id = ?', userId);
    const others = await all<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?', conversationId, userId);
    await this.send(others.map((o) => o.user_id), 'typing', { conversationId, userId, displayName: u?.display_name ?? '', isTyping: !!data?.isTyping });
  }
  private async onDelivered(userId: number, data: any) {
    const conversationId = Number(data?.conversationId);
    const messageId = Number(data?.messageId);
    if (![conversationId, messageId].every((n) => Number.isInteger(n) && n > 0)) return;
    const m = await first<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM messages WHERE id = ? AND conversation_id = ?', messageId, conversationId);
    if (!m || m.user_id === userId || !(await this.isMember(conversationId, userId))) return;
    const r = await run(this.env.DB, `UPDATE conversation_members SET last_delivered_message_id = ? WHERE conversation_id = ? AND user_id = ? AND last_delivered_message_id < ?`,
      messageId, conversationId, userId, messageId);
    if (!r.changes) return;
    const members = await all<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', conversationId);
    await this.send(members.map((x) => x.user_id), 'conversation:delivered', { conversationId, userId, messageId });
  }

  // ---- moderation backlog timer (set by moderation.ts via scheduleModeration) ----
  async scheduleModeration(delayMs: number) {
    const at = Date.now() + Math.max(0, delayMs);
    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > at) await this.ctx.storage.setAlarm(at);
  }
  async alarm() {
    const { sweep } = await import('./moderation');
    const next = await sweep(this.env);
    if (next != null) await this.ctx.storage.setAlarm(Date.now() + Math.max(1000, next));
  }
}

// ---- helpers for routes ----

export const hub = (env: Env) => env.HUB.get(env.HUB.idFromName('global'));

export async function emitToUsers(env: Env, userIds: number[], event: string, data: unknown, perUser?: Record<number, unknown>) {
  if (!userIds.length) return;
  try { await hub(env).send(userIds, event, data, perUser); } catch (err) { console.warn('[hub] emit failed', (err as Error)?.message); }
}
export async function emitToUser(env: Env, userId: number, event: string, data: unknown) {
  return emitToUsers(env, [userId], event, data);
}
export async function conversationMemberIds(env: Env, convId: number) {
  return (await all<{ user_id: number }>(env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', convId)).map((r) => r.user_id);
}
/** Same payload to every member of a conversation (≈ Socket.IO room `conv:<id>`). */
export async function emitToConversation(env: Env, convId: number, event: string, data: unknown) {
  return emitToUsers(env, await conversationMemberIds(env, convId), event, data);
}
export async function emitToAdmins(env: Env, event: string, data: unknown) {
  try { await hub(env).sendToAdmins(event, data); } catch { /* ignore */ }
}
export async function onlineSet(env: Env): Promise<Set<number>> {
  try { return new Set(await hub(env).online()); } catch { return new Set(); }
}
export async function disconnectUser(env: Env, userId: number) {
  try { await hub(env).disconnect(userId); } catch { /* ignore */ }
}
