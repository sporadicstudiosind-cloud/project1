import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, connectSocket, waitForEvent, expectNoEvent, sleep } from './helpers.js';
import { attachSocket } from '../src/socket.js';

let httpServer;
let io;
let app;
let base;
const openSockets = [];

function track(s) {
  openSockets.push(s);
  return s;
}

function connectAs(user) {
  return connectSocket(base, { extraHeaders: { cookie: `sc_token=${user.token}` } }).then(track);
}

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer);
  app = createApp({ io });
  attachSocket(io);
  httpServer.on('request', app);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  for (const s of openSockets) s.close();
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => httpServer.close(() => resolve()));
});

describe('socket authentication', () => {
  it('accepts a valid sc_token cookie in extraHeaders', async () => {
    const u = await makeUser(app, { prefix: 'sck' });
    const s = await connectAs(u);
    expect(s.connected).toBe(true);
  });

  it('accepts a valid token passed via handshake auth', async () => {
    const u = await makeUser(app, { prefix: 'sckauth' });
    const s = await connectSocket(base, { auth: { token: u.token } });
    track(s);
    expect(s.connected).toBe(true);
  });

  it('rejects a bad token with an "unauthorized" error', async () => {
    await expect(connectSocket(base, { auth: { token: 'garbage.token.value' } })).rejects.toThrow(/unauthorized/);
  });

  it('rejects a connection with no credentials', async () => {
    await expect(connectSocket(base, {})).rejects.toThrow(/unauthorized/);
  });
});

describe('message:new relay', () => {
  it('user B receives message:new when A posts via REST', async () => {
    const a = await makeUser(app, { prefix: 'mna' });
    const b = await makeUser(app, { prefix: 'mnb' });
    const dm = await createDM(a, b);

    const sb = await connectAs(b);
    const received = waitForEvent(sb, 'message:new', { predicate: (m) => m.conversationId === dm.id });

    const res = await a.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'realtime hi' });
    expect(res.status).toBe(201);

    const msg = await received;
    expect(msg.id).toBe(res.body.message.id);
    expect(msg.body).toBe('realtime hi');
    expect(msg.author.id).toBe(a.user.id);
  });
});

describe('typing relay', () => {
  it('relays typing to the other member but not back to the sender', async () => {
    const a = await makeUser(app, { prefix: 'tya' });
    const b = await makeUser(app, { prefix: 'tyb' });
    const dm = await createDM(a, b);

    const sa = await connectAs(a);
    const sb = await connectAs(b);
    await sleep(50);

    const atB = waitForEvent(sb, 'typing', { predicate: (p) => p.conversationId === dm.id });
    const noEcho = expectNoEvent(sa, 'typing', 500);

    sa.emit('typing', { conversationId: dm.id, isTyping: true });

    const payload = await atB;
    expect(payload).toMatchObject({
      conversationId: dm.id,
      userId: a.user.id,
      isTyping: true,
    });
    expect(payload.displayName).toBeTypeOf('string');
    await noEcho;
  });

  it('ignores typing for a conversation the sender is not in', async () => {
    const a = await makeUser(app, { prefix: 'tyx1' });
    const b = await makeUser(app, { prefix: 'tyx2' });
    const outsider = await makeUser(app, { prefix: 'tyx3' });
    const dm = await createDM(a, b);

    const so = await connectAs(outsider);
    const sb = await connectAs(b);
    await sleep(50);

    const noTyping = expectNoEvent(sb, 'typing', 500);
    so.emit('typing', { conversationId: dm.id, isTyping: true });
    await noTyping;
  });
});

describe('presence', () => {
  it('members see presence online then offline when a user connects and disconnects', async () => {
    const p = await makeUser(app, { prefix: 'prp' });
    const q = await makeUser(app, { prefix: 'prq' });
    await createDM(p, q);

    const sq = await connectAs(q);
    await sleep(50);

    const online = waitForEvent(sq, 'presence', { predicate: (e) => e.userId === p.user.id && e.online === true });
    const sp = await connectAs(p);
    const onlineEvt = await online;
    expect(onlineEvt).toMatchObject({ userId: p.user.id, online: true });
    expect(onlineEvt.status).toBeTypeOf('string');

    const offline = waitForEvent(sq, 'presence', { predicate: (e) => e.userId === p.user.id && e.online === false });
    sp.close();
    const offlineEvt = await offline;
    expect(offlineEvt).toMatchObject({ userId: p.user.id, online: false });
    expect(offlineEvt.lastSeen).toBeTypeOf('number');
  });

  it('presence.refresh reports online related users', async () => {
    const r = await makeUser(app, { prefix: 'prr' });
    const s = await makeUser(app, { prefix: 'prs' });
    await createDM(r, s);

    const sr = await connectAs(r);
    const ss = await connectAs(s);
    await sleep(50);

    const ack = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no ack')), 3000);
      sr.emit('presence:refresh', (resp) => { clearTimeout(t); resolve(resp); });
    });
    expect(ack.online).toContain(s.user.id);
    ss.close();
  });
});

describe('conversation:new on being added to a group', () => {
  it('a user receives conversation:new when added to a group', async () => {
    const owner = await makeUser(app, { prefix: 'gno' });
    const other = await makeUser(app, { prefix: 'gnx' });
    const joiner = await makeUser(app, { prefix: 'gnj' });

    const group = (await owner.agent.post('/api/conversations').send({
      type: 'group',
      name: 'Socket Group',
      memberIds: [other.user.id],
    })).body.conversation;

    const sj = await connectAs(joiner);
    await sleep(50);
    const received = waitForEvent(sj, 'conversation:new', { predicate: (c) => c.id === group.id });

    const res = await owner.agent.post(`/api/conversations/${group.id}/members`).send({ userIds: [joiner.user.id] });
    expect(res.status).toBe(200);

    const conv = await received;
    expect(conv.id).toBe(group.id);
    expect(conv.type).toBe('group');
  });
});
