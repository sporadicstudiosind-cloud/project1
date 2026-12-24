import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import { first, all, run } from './db';
import { FAST_BUCKET, MESSAGE_BUCKET, REACTION_BUCKET, RATE_MESSAGE, RATE_REACTION, takeToken, bucketIdle, type BucketState } from './algo/token-bucket'; // ---- algo ----
import { checkNearDuplicate, DUPE_MESSAGE, DUPE_WINDOW_MS, type RecentHash } from './algo/simhash';
import { SPECTATOR_KEY } from './spectate'; // ---- spectate ----

// One global ChatHub Durable Object holds every client WebSocket (Hibernation API, so idle sockets cost nothing).
// Each socket is tagged `user:<id>`; its attachment carries `staff` (the user holds review_flags), computed at /ws upgrade
// and kept current by setStaff (WebSocket tags are fixed at accept, so staff routing reads the attachment). Routing is by user: the Worker resolves who should receive an
// event (e.g. a conversation's members from D1) and calls hub.send(userIds, event, data).
// Wire protocol (both directions): JSON text frames {"event": string, "data": any}.
// Client → server events handled here: typing, message:delivered, presence:refresh (reply event 'presence:list'),
// spectate:join / spectate:leave (reply event 'spectate:status'; see spectate.ts).
// ---- spectate ---- `spectate` in the attachment is the conversation this socket watches live (staff, read-only), set
// by spectate:join after a permission check. An in-memory index (convId → sockets), rebuilt from the attachments after
// hibernation, lets send() forward a conversation's events to its spectators with no D1 query.

type Attachment = { userId: number; staff: boolean; spectate?: number | null; call?: number | null; callAt?: number; phone?: boolean };
const CALL_STALE_MS = 95_000; // three missed heartbeats
/** Events forwarded to spectators of the conversation named by the payload's conversationId. */
const SPECTATE_EVENTS = new Set(['message:new', 'message:updated', 'message:replies', 'message:votes', 'conversation:read', 'conversation:delivered']);

// Pending delivered receipts: key `${conversationId}:${userId}` → latest message id seen by that user.
const PENDING_KEY = 'pendingDelivered';
// ---- public notice ---- { text, on } shown on the login page (see setPublicNotice).
const PUBLIC_NOTICE_KEY = 'publicNotice';
export type PublicNotice = { text: string; on: boolean };
const FLUSH_MS = 30_000; // each flush also runs the whole alarm, so 3 s meant ~10k needless alarms a day. Live ticks are sent at once either way.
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

  /**
   * Send an event to every socket of the given users. `perUser` overrides data per user id (viewer-specific payloads).
   * ---- spectate ---- Conversation events also reach that conversation's spectators (see forwardToSpectators). `convId`
   * marks a conversation-wide send explicitly; without it, a send counts as one when it is a per-member fan-out (a
   * perUser map or several recipients), so a personal update to one user (a star, a bookmark) is never forwarded.
   */
  async send(userIds: number[], event: string, data: unknown, perUser?: Record<number, unknown>, convId?: number) {
    for (const id of new Set(userIds)) {
      const sockets = this.socketsOf(id);
      if (!sockets.length) continue;
      const frame = JSON.stringify({ event, data: perUser && id in perUser ? perUser[id] : data });
      for (const ws of sockets) this.sendRaw(ws, frame);
    }
    if (convId != null || perUser || new Set(userIds).size > 1) this.forwardToSpectators(event, data, perUser, convId);
  }

  // ---- spectate ----
  private spectIndex: Map<number, Set<WebSocket>> | null = null;
  /** convId → spectating sockets. Built once per instance from the attachments (after hibernation memory is empty). */
  private spectators() {
    if (!this.spectIndex) {
      this.spectIndex = new Map();
      for (const ws of this.ctx.getWebSockets()) {
        const cid = (ws.deserializeAttachment() as Attachment | null)?.spectate;
        if (cid) this.indexSpectator(ws, cid);
      }
    }
    return this.spectIndex;
  }
  private indexSpectator(ws: WebSocket, convId: number) {
    const idx = this.spectIndex!;
    if (!idx.has(convId)) idx.set(convId, new Set());
    idx.get(convId)!.add(ws);
  }
  private forwardToSpectators(event: string, data: unknown, perUser: Record<number, unknown> | undefined, convId?: number) {
    if (!SPECTATE_EVENTS.has(event)) return;
    const idx = this.spectators();
    if (!idx.size) return;
    // The spectators' copy: the SPECTATOR_KEY entry of a per-member map, else the shared payload, else any member's copy.
    const payload: any = perUser ? (perUser[SPECTATOR_KEY] ?? data ?? Object.values(perUser)[0]) : data;
    const cid = convId ?? Number(payload?.conversationId);
    const sockets = cid ? idx.get(cid) : undefined;
    if (!sockets?.size || payload == null) return;
    const frame = JSON.stringify({ event, data: payload });
    for (const ws of sockets) this.sendRaw(ws, frame);
  }
  /** Ends a socket's spectate session; with `error` (or `recheck`) the client is told why. */
  private stopSpectating(ws: WebSocket, notify?: { error?: string; recheck?: boolean }) {
    const a = ws.deserializeAttachment() as Attachment | null;
    const cid = a?.spectate;
    if (!a || !cid) return;
    ws.serializeAttachment({ ...a, spectate: null } satisfies Attachment);
    const set = this.spectators().get(cid);
    set?.delete(ws);
    if (set && !set.size) this.spectIndex!.delete(cid);
    if (notify) this.sendRaw(ws, JSON.stringify({ event: 'spectate:status', data: { conversationId: cid, active: false, ...notify } }));
  }
  private async onSpectateJoin(ws: WebSocket, a: Attachment, data: any) {
    const conversationId = Number(data?.conversationId);
    const reply = (active: boolean, error?: string) =>
      this.sendRaw(ws, JSON.stringify({ event: 'spectate:status', data: { conversationId, active, ...(error ? { error } : {}) } }));
    if (!Number.isInteger(conversationId) || conversationId <= 0) return reply(false, 'Invalid conversation');
    const { spectateJoinCheck } = await import('./spectate');
    const error = await spectateJoinCheck(this.env, a.userId, conversationId);
    if (error) return reply(false, error);
    if (a.spectate && a.spectate !== conversationId) this.stopSpectating(ws);
    const fresh = (ws.deserializeAttachment() as Attachment | null) ?? a;
    ws.serializeAttachment({ ...fresh, spectate: conversationId } satisfies Attachment);
    this.spectators();
    this.indexSpectator(ws, conversationId);
    reply(true);
  }
  /**
   * Ends spectate sessions: those of `userIds` with recheck (their roles or permissions changed: the client re-opens,
   * which checks again), or, without userIds, every session whose user is not in `keep` (the owner's switch went off).
   */
  async endSpectating(opts: { userIds?: number[]; keep?: number[]; error?: string; recheck?: boolean }) {
    const only = opts.userIds ? new Set(opts.userIds) : null;
    const keep = new Set(opts.keep ?? []);
    for (const set of [...this.spectators().values()]) {
      for (const ws of [...set]) {
        const a = ws.deserializeAttachment() as Attachment | null;
        if (!a || keep.has(a.userId) || (only && !only.has(a.userId))) continue;
        this.stopSpectating(ws, { ...(opts.error ? { error: opts.error } : {}), ...(opts.recheck ? { recheck: true } : {}) });
      }
    }
  }
  /**
   * Several sends in one RPC: each item goes to its users (keeps fan-outs to many people at one subrequest).
   * `staff` (user id → holds review_flags) first updates who receives staff events, for role/permission changes.
   */
  async sendMany(items: { userIds: number[]; event: string; data: unknown }[], staff?: Record<number, boolean>) {
    if (staff) await this.setStaff(staff);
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
    // ---- spectate ---- their permissions may have changed: end their live sessions; the client re-opens (re-checked).
    await this.endSpectating({ userIds: Object.keys(staff).map(Number), recheck: true });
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
  // ---- public notice ---- the login-page notice lives in this object's own storage, not D1, so it still works while
  // the D1 quota is spent. Read by GET /api/public/notice (index.ts), written by the admin route.
  async setPublicNotice(notice: { text: string; on: boolean }): Promise<PublicNotice> {
    const v: PublicNotice = { text: String(notice.text ?? '').slice(0, 300), on: !!notice.on };
    await this.ctx.storage.put(PUBLIC_NOTICE_KEY, v);
    return v;
  }
  async getPublicNotice(): Promise<PublicNotice> {
    return (await this.ctx.storage.get<PublicNotice>(PUBLIC_NOTICE_KEY)) ?? { text: '', on: false };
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
      spectatorSockets: [...this.spectators().values()].reduce((n, set) => n + set.size, 0),
      pendingReceipts: Object.keys(this.pending).length,
      nextAlarmAt: (await this.ctx.storage.getAlarm()) ?? null,
      hubStartedAt: this.startedAt,
    };
  }
  // ---- algo ---- Flood protection. Every send/reaction already costs the Worker one RPC to this single global object, and a
  // DO instance is single-threaded and unique, so the buckets are correct across Worker isolates with ZERO D1 queries or
  // writes. State lives in memory only: if the hub is evicted (only after it has been idle), buckets restart full —
  // the same state they would have refilled to anyway — and the 2-minute duplicate window starts empty (fail-open).
  private flood = new Map<number, { msg?: BucketState; fast?: BucketState; rx?: BucketState; recent?: RecentHash[] }>();
  private floodSweptAt = 0;
  /**
   * One call per guarded action. kind 'msg' takes a message token and, when `simhash` is given, refuses a near-duplicate
   * of the sender's last 5 messages in 2 minutes (recording the hash when it passes); kind 'rx' (reactions, votes) takes
   * a token from the looser bucket. The caller skips staff.
   */
  async guard(userId: number, kind: 'msg' | 'fast' | 'rx', simhash?: string | null): Promise<
    { ok: true } | { ok: false; reason: 'rate_limited'; error: string; retryAfter: number } | { ok: false; reason: 'duplicate'; error: string }> {
    const t = Date.now();
    if (t - this.floodSweptAt > 60_000) {
      this.floodSweptAt = t;
      for (const [uid, s] of this.flood) {
        const fresh = (s.recent ?? []).some((r) => t - r.t < DUPE_WINDOW_MS);
        if (!fresh && bucketIdle(s.msg, t, MESSAGE_BUCKET) && bucketIdle(s.fast, t, FAST_BUCKET) && bucketIdle(s.rx, t, REACTION_BUCKET)) this.flood.delete(uid);
      }
    }
    let s = this.flood.get(userId);
    if (!s) this.flood.set(userId, (s = {}));
    const cfg = kind === 'msg' ? MESSAGE_BUCKET : kind === 'fast' ? FAST_BUCKET : REACTION_BUCKET;
    const r = takeToken(s[kind], t, cfg);
    s[kind] = r.state;
    if (!r.ok) {
      return { ok: false, reason: 'rate_limited', error: kind === 'rx' ? RATE_REACTION : RATE_MESSAGE, retryAfter: Math.max(1, Math.ceil(r.retryAfterMs / 1000)) };
    }
    if (kind !== 'rx' && simhash) {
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

  // ---- voice ---- Who is in a call lives on the sockets (attachment `call`), so it survives hibernation. A socket that has
  // not sent a heartbeat for CALL_STALE_MS is treated as gone.
  private callLog = new Map<number, number>(); // conversation -> last "started a voice call" (memory only)
  private inCall(convId: number, except?: WebSocket) {
    const t = Date.now();
    return this.ctx.getWebSockets().filter((ws) => {
      if (ws === except || ws.readyState !== WebSocket.OPEN) return false;
      const a = ws.deserializeAttachment() as Attachment | null;
      return a?.call === convId && t - (a.callAt ?? 0) < CALL_STALE_MS;
    });
  }
  private callUsers(convId: number, except?: WebSocket) {
    return [...new Set(this.inCall(convId, except).map((ws) => (ws.deserializeAttachment() as Attachment).userId))];
  }
  private callPhone(convId: number, except?: WebSocket) {
    return this.inCall(convId, except).some((ws) => !!(ws.deserializeAttachment() as Attachment).phone);
  }
  private emitWs(ws: WebSocket, event: string, data: unknown) { this.sendRaw(ws, JSON.stringify({ event, data })); }
  private async announceCall(convId: number, except?: WebSocket) {
    const members = await all<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', convId);
    await this.send(members.map((m) => m.user_id), 'call:state', { conversationId: convId, users: this.callUsers(convId, except), phone: this.callPhone(convId, except) });
    return members.map((m) => m.user_id);
  }
  /** Takes a socket out of its call; with `reason`, tells that client why. */
  private async leaveCall(ws: WebSocket, reason?: string) {
    const a = ws.deserializeAttachment() as Attachment | null;
    const convId = a?.call;
    if (!a || !convId) return;
    try { ws.serializeAttachment({ ...a, call: null, callAt: undefined } satisfies Attachment); } catch { /* closing */ }
    if (reason) this.emitWs(ws, 'call:ended', { conversationId: convId, reason });
    await this.announceCall(convId, ws.readyState === WebSocket.OPEN ? undefined : ws);
  }
  private async onCallJoin(ws: WebSocket, userId: number, data: any) {
    const conversationId = Number(data?.conversationId);
    const fail = (reason: string) => this.emitWs(ws, 'call:ended', { conversationId, reason });
    if (!Number.isInteger(conversationId) || conversationId <= 0) return fail('Invalid chat');
    const g = await this.guard(userId, 'rx');
    if (!g.ok) return fail(g.error);
    const { voiceBlock, relayServers, logCall, callFull } = await import('./voice');
    const blocked = await voiceBlock(this.env, userId, conversationId);
    if (blocked) return fail(blocked);
    const iceServers = await relayServers(this.env);
    if (!iceServers) return fail('Voice calls are not available right now');
    // One call per person: joining here leaves any other call or tab.
    for (const other of this.socketsOf(userId)) {
      if (other !== ws && (other.deserializeAttachment() as Attachment | null)?.call) await this.leaveCall(other, 'You joined from another tab');
    }
    if ((ws.deserializeAttachment() as Attachment | null)?.call) await this.leaveCall(ws);
    // No awaits between the head count and taking the seat.
    const peers = this.callUsers(conversationId).filter((id) => id !== userId);
    const phone = data?.phone === true;
    const full = callFull(peers.length, this.callPhone(conversationId), phone);
    if (full) return fail(full);
    ws.serializeAttachment({ ...(ws.deserializeAttachment() as Attachment), call: conversationId, callAt: Date.now(), phone } satisfies Attachment);
    this.emitWs(ws, 'call:joined', { conversationId, iceServers, peers });
    const members = await this.announceCall(conversationId);
    if (peers.length || data?.rejoin) return;
    if (members.length === 2) await this.send(members.filter((id) => id !== userId), 'call:ring', { conversationId, from: userId });
    if (Date.now() - (this.callLog.get(conversationId) ?? 0) < 60_000) return;
    this.callLog.set(conversationId, Date.now());
    const { row, viewers } = await logCall(this.env, userId, conversationId);
    if (!row) return;
    const { serializeMessageForViewers } = await import('./serialize');
    await this.send(viewers.map((v) => v.id), 'message:new', null, await serializeMessageForViewers(this.env, row, viewers, new Set(await this.online())));
  }
  /** Relays WebRTC setup between two people in the same call. Anything else is dropped. */
  private onCallSignal(ws: WebSocket, userId: number, data: any) {
    const convId = (ws.deserializeAttachment() as Attachment | null)?.call;
    const to = Number(data?.to);
    if (!convId || !to || to === userId) return;
    const d = data.description, c = data.candidate;
    const payload: Record<string, unknown> = { conversationId: convId, from: userId };
    if (d && (d.type === 'offer' || d.type === 'answer') && typeof d.sdp === 'string') payload.description = { type: d.type, sdp: d.sdp };
    else if (c && typeof c.candidate === 'string') payload.candidate = { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null };
    else return;
    for (const peer of this.inCall(convId)) {
      if ((peer.deserializeAttachment() as Attachment).userId === to) this.emitWs(peer, 'call:signal', payload);
    }
  }
  private async onCallBeat(ws: WebSocket, userId: number) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a?.call) return this.emitWs(ws, 'call:ended', { conversationId: null, reason: 'The call ended' });
    ws.serializeAttachment({ ...a, callAt: Date.now() } satisfies Attachment);
    const { voiceBlock } = await import('./voice');
    const blocked = await voiceBlock(this.env, userId, a.call);
    if (blocked) await this.leaveCall(ws, blocked);
  }
  /** Calls going on in this user's chats (after a page load). No D1 query when nobody is in a call. */
  private async onCallSync(ws: WebSocket, userId: number) {
    const ids = new Set<number>();
    for (const s of this.ctx.getWebSockets()) { const c = (s.deserializeAttachment() as Attachment | null)?.call; if (c) ids.add(c); }
    const active: Record<number, number[]> = {};
    const phones: number[] = [];
    for (const id of ids) {
      const users = this.callUsers(id);
      if (!users.length || !(await this.isMember(id, userId))) continue;
      active[id] = users;
      if (this.callPhone(id)) phones.push(id);
    }
    this.emitWs(ws, 'call:list', { active, phones });
  }

  // ---- client messages ----

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a || typeof message !== 'string' || message.length > (message.startsWith('{"event":"call:signal"') ? 16_384 : 4096)) return;
    let msg: { event?: string; data?: any };
    try { msg = JSON.parse(message); } catch { return; }
    try {
      if (msg.event === 'typing') await this.onTyping(a.userId, msg.data);
      else if (msg.event === 'message:delivered') await this.onDelivered(a.userId, msg.data);
      // ---- voice ----
      else if (msg.event === 'call:join') await this.onCallJoin(ws, a.userId, msg.data);
      else if (msg.event === 'call:leave') await this.leaveCall(ws);
      else if (msg.event === 'call:signal') this.onCallSignal(ws, a.userId, msg.data);
      else if (msg.event === 'call:beat') await this.onCallBeat(ws, a.userId);
      else if (msg.event === 'call:sync') await this.onCallSync(ws, a.userId);
      else if (msg.event === 'spectate:join') await this.onSpectateJoin(ws, a, msg.data); // ---- spectate ----
      else if (msg.event === 'spectate:leave') {
        const cid = a.spectate;
        this.stopSpectating(ws);
        if (cid) this.sendRaw(ws, JSON.stringify({ event: 'spectate:status', data: { conversationId: cid, active: false } }));
      }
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
    if (a.spectate) this.spectators().get(a.spectate)?.delete(ws); // ---- spectate ----
    if (a.call) await this.leaveCall(ws); // ---- voice ----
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
    await this.loadPending();
    if ((this.pending[`${conversationId}:${userId}`]?.m ?? 0) >= messageId) return; // already recorded: no lookups
    const m = await first<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM messages WHERE id = ? AND conversation_id = ?', messageId, conversationId);
    if (!m || m.user_id === userId) return;
    const cm = await first<{ last_delivered_message_id: number }>(this.env.DB,
      'SELECT last_delivered_message_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?', conversationId, userId);
    if (!cm) return;
    const key = `${conversationId}:${userId}`;
    const known = Math.max(cm.last_delivered_message_id ?? 0, this.pending[key]?.m ?? 0);
    if (messageId <= known) return;
    this.pending[key] = { c: conversationId, u: userId, m: messageId };
    await this.ctx.storage.put(PENDING_KEY, this.pending);
    await this.scheduleFlush();
    await this.send(await this.membersOf(conversationId), 'conversation:delivered', { conversationId, userId, messageId });
  }

  /** Member ids for receipt fan-out, kept 15 s: every member's device reports each message, all within a moment. */
  private memberMemo = new Map<number, { at: number; ids: number[] }>();
  private async membersOf(conversationId: number): Promise<number[]> {
    const hit = this.memberMemo.get(conversationId);
    if (hit && Date.now() - hit.at < 15_000) return hit.ids;
    const ids = (await all<{ user_id: number }>(this.env.DB, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', conversationId)).map((r) => r.user_id);
    if (this.memberMemo.size > 200) this.memberMemo.clear();
    this.memberMemo.set(conversationId, { at: Date.now(), ids });
    return ids;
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
    // ---- deleted retention ---- purge kept deletes past deleted_retention_days (<= 5 queries, <= 50 rows per tick;
    // every PURGE_INTERVAL_MS, sooner while a backlog remains). Keeps the alarm chain alive at that cadence.
    try {
      if (Date.now() >= this.deletedDueAt) {
        const { purgeExpiredDeleted, PURGE_INTERVAL_MS } = await import('./deleted-messages');
        const p = await purgeExpiredDeleted(this.env);
        this.deletedDueAt = Date.now() + (p.more ? 5000 : PURGE_INTERVAL_MS);
      }
    } catch (err) {
      console.warn('[hub] deleted-retention purge failed, will retry', (err as Error)?.message);
      this.deletedDueAt = Date.now() + 10 * 60_000;
    }
    at = at == null ? this.deletedDueAt : Math.min(at, this.deletedDueAt);
    // ---- account purge ---- deleted accounts' kept deletes + stored files, then the one-time retroactive sweep
    // (<= ~6 queries and one storage call per tick; every second while there is work, else every 6 hours).
    try {
      if (Date.now() >= this.purgeDueAt) {
        const { accountPurgeTick } = await import('./account-purge');
        const next = await accountPurgeTick(this.env);
        this.purgeDueAt = Date.now() + (next ?? 6 * 60 * 60_000);
      }
    } catch (err) {
      console.warn('[hub] account purge failed, will retry', (err as Error)?.message);
      this.purgeDueAt = Date.now() + 60_000;
    }
    at = at == null ? this.purgeDueAt : Math.min(at, this.purgeDueAt);
    if (at != null) await this.ctx.storage.setAlarm(at);
  }
  // ---- account purge ----
  private purgeDueAt = 0;
  /** An account was deleted: run the purge within a second. */
  async wakePurge() {
    this.purgeDueAt = 0;
    const at = Date.now() + 1000;
    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > at) await this.ctx.storage.setAlarm(at);
  }
  private deletedDueAt = 0; // ---- deleted retention ----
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
/** Same payload to every member of a conversation (≈ Socket.IO room `conv:<id>`), and to its spectators. */
export async function emitToConversation(env: Env, convId: number, event: string, data: unknown) {
  const ids = await conversationMemberIds(env, convId);
  try { await hub(env).send(ids, event, data, undefined, convId); } catch (err) { console.warn('[hub] emit failed', (err as Error)?.message); }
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
export async function floodGuard(env: Env, userId: number, kind: 'msg' | 'fast' | 'rx', simhash?: string | null) {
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
/** ---- account purge ---- Starts the chunked purge of a just-deleted account (ChatHub alarm). */
export async function wakeAccountPurge(env: Env) {
  try { await hub(env).wakePurge(); } catch (err) { console.warn('[hub] purge wake failed', (err as Error)?.message); }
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
