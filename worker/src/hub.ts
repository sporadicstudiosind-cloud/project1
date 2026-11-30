import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import { first, all, run } from './db';
import { MESSAGE_BUCKET, REACTION_BUCKET, RATE_MESSAGE, RATE_REACTION, takeToken, bucketIdle, type BucketState } from './algo/token-bucket'; // ---- algo ----
import { checkNearDuplicate, DUPE_MESSAGE, DUPE_WINDOW_MS, type RecentHash } from './algo/simhash';

// One global ChatHub Durable Object holds every client WebSocket (Hibernation API, so idle sockets cost nothing).
// Each socket is tagged `user:<id>`; its attachment carries `staff` (the user holds review_flags), computed at /ws upgrade
// and kept current by setStaff (WebSocket tags are fixed at accept, so staff routing reads the attachment). Routing is by user: the Worker resolves who should receive an
// event (e.g. a conversation's members from D1) and calls hub.send(userIds, event, data).
// Wire protocol (both directions): JSON text frames {"event": string, "data": any}.
// Client → server events handled here: typing, message:delivered, presence:refresh (reply event 'presence:list').

type Attachment = { userId: number; staff: boolean };

// Pending delivered receipts: key `${conversationId}:${userId}` → latest message id seen by that user.
const PENDING_KEY = 'pendingDelivered';
const FLUSH_MS = 3000;
type PendingMap = Record<string, { c: number; u: number; m: number }>;

export class ChatHub extends DurableObject<Env> {
  /** Worker → hub: upgrade an authenticated request (userId verified by the Worker). */
  async fetch(request: Request): Promise<Response> {
    const userId = Number(request.headers.get('x-user-id'));
    const staff = request.headers.get('x-user-staff') === '1';
    if (!userId || request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 400 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const wasOnline = this.socketsOf(userId).length > 0;
    this.ctx.acceptWebSocket(server, [`user:${userId}`]);
    server.serializeAttachment({ userId, staff } satisfies Attachment);
    if (!wasOnline) this.ctx.waitUntil(this.announcePresence(userId, true));
    this.ctx.waitUntil(this.wakeVoice(false)); // ---- media ---- keep the voice sweeper alarm chain alive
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
  /**
   * Several sends in one RPC: each item goes to its users (keeps fan-outs to many people at one subrequest).
   * `staff` (user id → holds review_flags) first updates who receives staff events, for role/permission changes.
   */
  async sendMany(items: { userIds: number[]; event: string; data: unknown }[], staff?: Record<number, boolean>) {
    if (staff) this.setStaff(staff);
    for (const it of items) await this.send(it.userIds, it.event, it.data);
  }
  /** Re-flags the open sockets of these users as staff or not (already-connected users join/leave without reconnecting). */
  async setStaff(staff: Record<number, boolean>) {
    for (const [id, on] of Object.entries(staff)) {
      for (const ws of this.socketsOf(Number(id))) {
        const a = ws.deserializeAttachment() as Attachment | null;
        if (a && a.staff !== !!on) ws.serializeAttachment({ ...a, staff: !!on } satisfies Attachment);
      }
    }
  }
  private staffSockets() {
    return this.ctx.getWebSockets().filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.staff);
  }
  async sendToStaff(event: string, data: unknown) {
    const frame = JSON.stringify({ event, data });
    for (const ws of this.staffSockets()) this.sendRaw(ws, frame);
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
  private startedAt = Date.now();
  /** Admin system view: socket counts, pending receipts, the next alarm and when this hub instance started (no user data). */
  async stats() {
    await this.loadPending();
    const users = new Set<number>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.userId) users.add(a.userId);
    }
    return {
      connections: this.ctx.getWebSockets().length,
      onlineUsers: users.size,
      staffSockets: this.staffSockets().length,
      pendingReceipts: Object.keys(this.pending).length,
      nextAlarmAt: (await this.ctx.storage.getAlarm()) ?? null,
      hubStartedAt: this.startedAt,
    };
  }
  // ---- algo ---- Flood protection. Every send/reaction already costs the Worker one RPC to this single global object, and a
  // DO instance is single-threaded and unique, so the buckets are correct across Worker isolates with ZERO D1 queries or
  // writes. State lives in memory only: if the hub is evicted (only after it has been idle), buckets restart full —
  // the same state they would have refilled to anyway — and the 2-minute duplicate window starts empty (fail-open).
  private flood = new Map<number, { msg?: BucketState; rx?: BucketState; recent?: RecentHash[] }>();
  private floodSweptAt = 0;
  /**
   * One call per guarded action. kind 'msg' takes a message token and, when `simhash` is given, refuses a near-duplicate
   * of the sender's last 5 messages in 2 minutes (recording the hash when it passes); kind 'rx' (reactions, votes) takes
   * a token from the looser bucket. The caller skips staff.
   */
  async guard(userId: number, kind: 'msg' | 'rx', simhash?: string | null): Promise<
    { ok: true } | { ok: false; reason: 'rate_limited'; error: string; retryAfter: number } | { ok: false; reason: 'duplicate'; error: string }> {
    const t = Date.now();
    if (t - this.floodSweptAt > 60_000) {
      this.floodSweptAt = t;
      for (const [uid, s] of this.flood) {
        const fresh = (s.recent ?? []).some((r) => t - r.t < DUPE_WINDOW_MS);
        if (!fresh && bucketIdle(s.msg, t, MESSAGE_BUCKET) && bucketIdle(s.rx, t, REACTION_BUCKET)) this.flood.delete(uid);
      }
    }
    let s = this.flood.get(userId);
    if (!s) this.flood.set(userId, (s = {}));
    const cfg = kind === 'msg' ? MESSAGE_BUCKET : REACTION_BUCKET;
    const r = takeToken(s[kind], t, cfg);
    s[kind] = r.state;
    if (!r.ok) {
      return { ok: false, reason: 'rate_limited', error: kind === 'msg' ? RATE_MESSAGE : RATE_REACTION, retryAfter: Math.max(1, Math.ceil(r.retryAfterMs / 1000)) };
    }
    if (kind === 'msg' && simhash) {
      const d = checkNearDuplicate(s.recent, simhash, t);
      s.recent = d.recent;
      if (d.dupe) return { ok: false, reason: 'duplicate', error: DUPE_MESSAGE };
    }
    return { ok: true };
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
      WHERE me.user_id = ? AND o.user_id != ? AND me.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`, userId, userId);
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
    const u = await first<{ display_name: string; name_held_at: number | null }>(this.env.DB, 'SELECT display_name, name_held_at FROM users WHERE id = ?', userId);
    if (u?.name_held_at != null) return; // name-held accounts are hidden and cannot take part
    const others = await all<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?', conversationId, userId);
    await this.send(others.map((o) => o.user_id), 'typing', { conversationId, userId, displayName: u?.display_name ?? '', isTyping: !!data?.isTyping });
  }
  /**
   * Delivered receipts are NOT written per event (that was one D1 write per recipient per message). The latest id per
   * (conversation, user) is kept in `pending`, persisted to DO storage so it survives hibernation, emitted at once,
   * and flushed to D1 in one statement by alarm() at most every FLUSH_MS.
   */
  private async onDelivered(userId: number, data: any) {
    const conversationId = Number(data?.conversationId);
    const messageId = Number(data?.messageId);
    if (![conversationId, messageId].every((n) => Number.isInteger(n) && n > 0)) return;
    const m = await first<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM messages WHERE id = ? AND conversation_id = ?', messageId, conversationId);
    if (!m || m.user_id === userId) return;
    const cm = await first<{ last_delivered_message_id: number }>(this.env.DB,
      'SELECT last_delivered_message_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?', conversationId, userId);
    if (!cm) return;
    await this.loadPending();
    const key = `${conversationId}:${userId}`;
    const known = Math.max(cm.last_delivered_message_id ?? 0, this.pending[key]?.m ?? 0);
    if (messageId <= known) return;
    this.pending[key] = { c: conversationId, u: userId, m: messageId };
    await this.ctx.storage.put(PENDING_KEY, this.pending);
    await this.scheduleFlush();
    const members = await all<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', conversationId);
    await this.send(members.map((x) => x.user_id), 'conversation:delivered', { conversationId, userId, messageId });
  }

  private pending: PendingMap = {};
  private pendingLoaded?: Promise<void>;
  /** Loads the persisted pending receipts once per DO instance (after hibernation/eviction this runs again). */
  private loadPending(): Promise<void> {
    this.pendingLoaded ??= (async () => {
      this.pending = (await this.ctx.storage.get<PendingMap>(PENDING_KEY)) ?? {};
    })().catch((err) => { this.pendingLoaded = undefined; throw err; });
    return this.pendingLoaded;
  }
  /** Ensures an alarm fires within FLUSH_MS (never later than one that is already set). */
  private async scheduleFlush() {
    const at = Date.now() + FLUSH_MS;
    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > at) await this.ctx.storage.setAlarm(at);
  }
  /** One UPDATE ... FROM json_each for every pending receipt. Entries stay pending until D1 accepted them. */
  private async flushDelivered() {
    await this.loadPending();
    const snap = { ...this.pending };
    const entries = Object.values(snap);
    if (!entries.length) return;
    await run(this.env.DB, `UPDATE conversation_members SET last_delivered_message_id = x.m
      FROM (SELECT json_extract(value, '$.c') AS c, json_extract(value, '$.u') AS u, json_extract(value, '$.m') AS m FROM json_each(?)) AS x
      WHERE conversation_members.conversation_id = x.c AND conversation_members.user_id = x.u
        AND conversation_members.last_delivered_message_id < x.m`, JSON.stringify(entries));
    // Drop what was written; a newer value that arrived meanwhile stays pending.
    for (const [k, v] of Object.entries(snap)) if (this.pending[k]?.m === v.m) delete this.pending[k];
    if (Object.keys(this.pending).length) await this.ctx.storage.put(PENDING_KEY, this.pending);
    else await this.ctx.storage.delete(PENDING_KEY);
  }

  // ---- moderation backlog timer (set by moderation.ts via scheduleModeration) ----
  async scheduleModeration(delayMs: number) {
    const at = Date.now() + Math.max(0, delayMs);
    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > at) await this.ctx.storage.setAlarm(at);
  }
  // ---- schedule ---- scheduled-send timer: the alarm fires no later than `at` (never later than one already set).
  async scheduleSend(at: number) {
    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > at) await this.ctx.storage.setAlarm(Math.max(at, Date.now()));
  }
  private sweepTurn = false; // the previous tick delivered scheduled messages: let moderation have this one (query budget)
  /** Flush delivered receipts first (one batch), then deliver due scheduled messages OR drain the moderation backlog
   *  (alternating ticks, each within the free-plan query budget); the alarm is re-armed for the earliest need. */
  async alarm() {
    try {
      await this.flushDelivered();
    } catch (err) {
      console.warn('[hub] delivered flush failed, will retry', (err as Error)?.message);
    }
    // ---- schedule ----
    let schedAt: number | null = null;
    let handled = 0;
    const sched = await import('./schedule');
    try {
      if (!this.sweepTurn) {
        handled = await sched.sweepScheduled(this.env, { waitUntil: (p) => this.ctx.waitUntil(p), online: new Set(await this.online()) });
      }
      schedAt = await sched.nextScheduledAt(this.env);
    } catch (err) {
      console.warn('[hub] scheduled send failed, will retry', (err as Error)?.message);
      schedAt = Date.now() + 5000;
    }
    let next: number | null = null;
    if (handled > 0) this.sweepTurn = true;
    else {
      this.sweepTurn = false;
      const { sweep } = await import('./moderation');
      next = await sweep(this.env);
    }
    let at = next != null ? Date.now() + Math.max(1000, next) : null;
    if (schedAt != null) {
      const s = Math.max(schedAt, Date.now() + (handled > 0 || this.sweepTurn ? 1000 : 0));
      at = at == null ? s : Math.min(at, s);
    }
    if (Object.keys(this.pending).length) {
      const soon = Date.now() + FLUSH_MS;
      at = at == null ? soon : Math.min(at, soon);
    }
    // ---- media ---- voice auto-delete step (<= ~10 queries, <= 25 deletions per tick; re-armed at most 10 min out)
    try {
      if (Date.now() >= this.voiceDueAt) {
        const { sweepVoice, VOICE_INTERVAL_MS } = await import('./voice-retention');
        const v = await sweepVoice(this.env);
        this.voiceDueAt = v.retention ? Date.now() + (v.more ? 5000 : VOICE_INTERVAL_MS) : Number.MAX_SAFE_INTEGER;
      }
    } catch (err) {
      console.warn('[hub] voice sweep failed, will retry', (err as Error)?.message);
      this.voiceDueAt = Date.now() + 60_000;
    }
    if (this.voiceDueAt < Number.MAX_SAFE_INTEGER) at = at == null ? this.voiceDueAt : Math.min(at, this.voiceDueAt);
    if (at != null) await this.ctx.storage.setAlarm(at);
  }
  // ---- media ----
  private voiceDueAt = 0;
  /** Settings changed (or a socket connected): make sure an alarm runs soon so the voice sweeper starts/stops. */
  async wakeVoice(force = true) {
    if (force) this.voiceDueAt = 0;
    const current = await this.ctx.storage.getAlarm();
    const at = Date.now() + (force ? 1000 : 30 * 60_000);
    if (current == null || current > at) await this.ctx.storage.setAlarm(at);
  }
}

// ---- helpers for routes ----

export const hub = (env: Env) => env.HUB.get(env.HUB.idFromName('global'));

export async function emitToUsers(env: Env, userIds: number[], event: string, data: unknown, perUser?: Record<number, unknown>) {
  if (!userIds.length) return;
  try { await hub(env).send(userIds, event, data, perUser); } catch (err) { console.warn('[hub] emit failed', (err as Error)?.message); }
}
/** Many different payloads in one hub call (e.g. one profile per role holder to their contacts), optionally with
 *  staff-flag updates for those users (see ChatHub.setStaff). */
export async function emitMany(env: Env, items: { userIds: number[]; event: string; data: unknown }[], staff?: Record<number, boolean>) {
  const list = items.filter((it) => it.userIds.length);
  if (!list.length && !staff) return;
  try { await hub(env).sendMany(list, staff); } catch (err) { console.warn('[hub] emit failed', (err as Error)?.message); }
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
/** Event to every socket of a user who holds review_flags (the `staff` attachment flag). */
export async function emitToStaff(env: Env, event: string, data: unknown) {
  try { await hub(env).sendToStaff(event, data); } catch { /* ignore */ }
}
export async function onlineSet(env: Env): Promise<Set<number>> {
  try { return new Set(await hub(env).online()); } catch { return new Set(); }
}
/**
 * ---- algo ---- Flood guard for a user action (see ChatHub.guard). Throws 429 {error, retryAfter?, reason}. Fails open if the
 * hub cannot be reached (a flood limit must never take messaging down).
 */
export async function floodGuard(env: Env, userId: number, kind: 'msg' | 'rx', simhash?: string | null) {
  let r: Awaited<ReturnType<ChatHub['guard']>>;
  try { r = await hub(env).guard(userId, kind, simhash ?? null); } catch (err) {
    console.warn('[hub] flood guard unavailable', (err as Error)?.message);
    return;
  }
  if (r.ok) return;
  const { HttpError } = await import('./http');
  if (r.reason === 'rate_limited') throw new HttpError(429, r.error, { retryAfter: r.retryAfter, reason: r.reason });
  throw new HttpError(429, r.error, { reason: r.reason });
}
export async function disconnectUser(env: Env, userId: number) {
  try { await hub(env).disconnect(userId); } catch { /* ignore */ }
}

/**
 * Tells the members of many conversations to refetch them (`conversation:updated` with just the id: the client refetches
 * by id anyway). One query for all members plus one hub call per conversation, so a user who sat in dozens of chats
 * cannot blow the free-plan per-request budget the way a per-conversation serialization loop would. The suggestion box
 * (everyone is a member, no member list) is skipped.
 */
export async function emitConversationRefresh(env: Env, convIds: number[], max = 40) {
  const ids = [...new Set(convIds)].slice(0, max);
  if (!ids.length) return;
  const rows = await all<{ conversation_id: number; user_id: number }>(env.DB,
    `SELECT cm.conversation_id, cm.user_id FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
      WHERE c.is_global = 0 AND cm.conversation_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
  const byConv = new Map<number, number[]>();
  for (const r of rows) {
    if (!byConv.has(r.conversation_id)) byConv.set(r.conversation_id, []);
    byConv.get(r.conversation_id)!.push(r.user_id);
  }
  for (const [id, users] of byConv) await emitToUsers(env, users, 'conversation:updated', { id });
}
