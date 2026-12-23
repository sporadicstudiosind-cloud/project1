import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, connectSocket, waitForEvent, expectNoEvent } from './helpers.js';
import { attachSocket } from '../src/socket.js';

let httpServer;
let io;
let app;
let base;
const openSockets = [];

const track = (s) => { openSockets.push(s); return s; };
const connectAs = (user) => connectSocket(base, { extraHeaders: { cookie: `sc_token=${user.token}` } }).then(track);
const convUrl = (id) => `/api/conversations/${id}`;

async function getMember(user, convId, otherId) {
  const res = await user.agent.get(convUrl(convId));
  expect(res.status).toBe(200);
  return res.body.conversation.members.find((m) => m.id === otherId);
}

async function send(user, convId, body) {
  const res = await user.agent.post(`${convUrl(convId)}/messages`).send({ body });
  expect(res.status).toBe(201);
  return res.body.message;
}

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer);
  app = createApp({ io });
  attachSocket(io);
  httpServer.on('request', app);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${httpServer.address().port}`;
});

afterAll(async () => {
  for (const s of openSockets) s.close();
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => httpServer.close(() => resolve()));
});

describe('message:delivered socket event', () => {
  it('updates last_delivered_message_id and emits conversation:delivered to the sender', async () => {
    const a = await makeUser(app, { prefix: 'rda' });
    const b = await makeUser(app, { prefix: 'rdb' });
    const dm = await createDM(a, b);
    const msg = await send(a, dm.id, 'hello delivered');

    const sa = await connectAs(a);
    const sb = await connectAs(b);
    const got = waitForEvent(sa, 'conversation:delivered', { predicate: (p) => p.messageId === msg.id });
    sb.emit('message:delivered', { conversationId: dm.id, messageId: msg.id });
    const payload = await got;
    expect(payload).toEqual({ conversationId: dm.id, userId: b.user.id, messageId: msg.id });

    const bMember = await getMember(a, dm.id, b.user.id);
    expect(bMember.lastDeliveredMessageId).toBe(msg.id);
    expect(bMember.lastReadMessageId).toBe(0);
  });

  it('never moves delivered backwards', async () => {
    const a = await makeUser(app, { prefix: 'rdm' });
    const b = await makeUser(app, { prefix: 'rdn' });
    const dm = await createDM(a, b);
    const m1 = await send(a, dm.id, 'one');
    const m2 = await send(a, dm.id, 'two');
    const sb = await connectAs(b);
    sb.emit('message:delivered', { conversationId: dm.id, messageId: m2.id });
    await new Promise((r) => setTimeout(r, 150));
    sb.emit('message:delivered', { conversationId: dm.id, messageId: m1.id });
    await new Promise((r) => setTimeout(r, 150));
    expect((await getMember(a, dm.id, b.user.id)).lastDeliveredMessageId).toBe(m2.id);
  });

  it('ignores non-members, own messages and malformed payloads', async () => {
    const a = await makeUser(app, { prefix: 'rdi' });
    const b = await makeUser(app, { prefix: 'rdj' });
    const outsider = await makeUser(app, { prefix: 'rdo' });
    const dm = await createDM(a, b);
    const msg = await send(a, dm.id, 'ignore me');

    const sa = await connectAs(a);
    const so = await connectAs(outsider);
    const sb = await connectAs(b);

    // Outsider cannot mark delivery in someone else's conversation.
    const noOutsider = expectNoEvent(sa, 'conversation:delivered', 400);
    so.emit('message:delivered', { conversationId: dm.id, messageId: msg.id });
    await noOutsider;

    // The author cannot mark their own message delivered.
    const noOwn = expectNoEvent(sa, 'conversation:delivered', 400);
    sa.emit('message:delivered', { conversationId: dm.id, messageId: msg.id });
    await noOwn;

    // Message id from a different conversation is rejected.
    const other = await createDM(a, outsider);
    const otherMsg = await send(a, other.id, 'elsewhere');
    const noMismatch = expectNoEvent(sa, 'conversation:delivered', 400);
    sb.emit('message:delivered', { conversationId: dm.id, messageId: otherMsg.id });
    await noMismatch;

    // Malformed ids are ignored without throwing.
    const noBad = expectNoEvent(sa, 'conversation:delivered', 300);
    sb.emit('message:delivered', { conversationId: 'abc', messageId: null });
    sb.emit('message:delivered', null);
    await noBad;

    expect((await getMember(a, dm.id, b.user.id)).lastDeliveredMessageId).toBe(0);
  });
});

describe('read receipts', () => {
  it('reading implies delivered', async () => {
    const a = await makeUser(app, { prefix: 'rra' });
    const b = await makeUser(app, { prefix: 'rrb' });
    const dm = await createDM(a, b);
    const msg = await send(a, dm.id, 'read me');

    const res = await b.agent.post(`${convUrl(dm.id)}/read`).send({ messageId: msg.id });
    expect(res.status).toBe(204);
    const bView = await getMember(a, dm.id, b.user.id);
    expect(bView.lastReadMessageId).toBe(msg.id);
    expect(bView.lastDeliveredMessageId).toBe(msg.id);
  });

  it('read_receipts off: read is stored but not broadcast; others read as 0; toggling back on restores', async () => {
    const a = await makeUser(app, { prefix: 'rpa' });
    const b = await makeUser(app, { prefix: 'rpb' });
    const dm = await createDM(a, b);
    const sa = await connectAs(a);
    const sb = await connectAs(b);

    // Me response reflects the setting.
    const off = await b.agent.patch('/api/users/me').send({ readReceipts: false });
    expect(off.status).toBe(200);
    expect(off.body.user.readReceipts).toBe(false);

    const m1 = await send(a, dm.id, 'private read');
    const noBroadcast = expectNoEvent(sa, 'conversation:read', 400);
    const res = await b.agent.post(`${convUrl(dm.id)}/read`).send({ messageId: m1.id });
    expect(res.status).toBe(204);
    await noBroadcast;

    // Reader's own other tabs still sync.
    const ownSync = waitForEvent(sb, 'conversation:read', { predicate: (p) => p.messageId === m1.id });
    await b.agent.post(`${convUrl(dm.id)}/read`).send({ messageId: m1.id });
    await ownSync;

    // Stored server-side, but the other member sees 0 because b has receipts off.
    const aSeesB = await getMember(a, dm.id, b.user.id);
    expect(aSeesB.lastReadMessageId).toBe(0);
    // Delivery still works while receipts are off.
    expect(aSeesB.lastDeliveredMessageId).toBe(m1.id);

    // Toggle back on: broadcasts resume and reads become visible.
    const on = await b.agent.patch('/api/users/me').send({ readReceipts: true });
    expect(on.body.user.readReceipts).toBe(true);
    const m2 = await send(a, dm.id, 'public read');
    const broadcast = waitForEvent(sa, 'conversation:read', { predicate: (p) => p.messageId === m2.id });
    await b.agent.post(`${convUrl(dm.id)}/read`).send({ messageId: m2.id });
    expect((await broadcast).userId).toBe(b.user.id);
    expect((await getMember(a, dm.id, b.user.id)).lastReadMessageId).toBe(m2.id);
  });

  it('rejects a non-boolean readReceipts value', async () => {
    const a = await makeUser(app, { prefix: 'rpv' });
    const res = await a.agent.patch('/api/users/me').send({ readReceipts: 'no' });
    expect(res.status).toBe(400);
  });
});

describe('mark as unread', () => {
  it('brings the badge back for me only, and does nothing without a message from someone else', async () => {
    const a = await makeUser(app, 'unreada'); const b = await makeUser(app, 'unreadb');
    const conv = await createDM(a, b); const id = conv.id ?? conv;
    await send(a, id, 'mine');
    expect((await a.agent.post(`${convUrl(id)}/unread`)).body.conversation.unreadCount).toBe(0);
    await send(b, id, 'one'); const last = await send(b, id, 'two');
    await a.agent.post(`${convUrl(id)}/read`).send({ messageId: last.id });
    expect((await a.agent.get(convUrl(id))).body.conversation.unreadCount).toBe(0);
    const res = await a.agent.post(`${convUrl(id)}/unread`);
    expect(res.status).toBe(200); expect(res.body.conversation.unreadCount).toBe(1);
    expect((await b.agent.post(`${convUrl(id)}/unread`)).body.conversation.unreadCount).toBe(1);
    const c = await makeUser(app, 'unreadc');
    expect((await c.agent.post(`${convUrl(id)}/unread`)).status).toBeGreaterThanOrEqual(403);
  });
});
