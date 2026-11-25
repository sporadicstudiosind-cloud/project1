import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, connectSocket, waitForEvent } from './helpers.js';
import { attachSocket } from '../src/socket.js';
import { db } from '../src/db.js';

let httpServer;
let io;
let app;
let base;
const sockets = [];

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
  for (const s of sockets) s.close();
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => httpServer.close(() => resolve()));
});

const msgs = (id) => `/api/conversations/${id}/messages`;

describe('bug sweep', () => {
  it('search does not return hidden messages (no oracle on moderated text)', async () => {
    const root = await makeUser(app, { prefix: 'bsroot' });
    const a = await makeUser(app, { prefix: 'bsa' });
    const b = await makeUser(app, { prefix: 'bsb' });
    const dm = await createDM(a, b);
    const m = (await a.agent.post(msgs(dm.id)).send({ body: 'zanzibarquux one' })).body.message;
    const before = await b.agent.get('/api/conversations/search/messages').query({ q: 'zanzibarquux' });
    expect(before.body.results.map((r) => r.id)).toContain(m.id);
    db.prepare('UPDATE messages SET hidden_at = ? WHERE id = ?').run(Date.now(), m.id);
    const after = await b.agent.get('/api/conversations/search/messages').query({ q: 'zanzibarquux' });
    expect(after.body.results).toEqual([]);
    expect(root.user.id).toBeTruthy();
  });

  it('pinning sends each member their own copy (the star survives)', async () => {
    const a = await makeUser(app, { prefix: 'bspa' });
    const b = await makeUser(app, { prefix: 'bspb' });
    const dm = await createDM(a, b);
    const m = (await a.agent.post(msgs(dm.id)).send({ body: 'pin me' })).body.message;
    expect((await b.agent.post(`/api/messages/${m.id}/star`).send({ starred: true })).status).toBe(204);
    const sb = await connectSocket(base, { extraHeaders: { cookie: `sc_token=${b.token}` } });
    sockets.push(sb);
    const got = waitForEvent(sb, 'message:updated', { predicate: (p) => p.id === m.id });
    expect((await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/pin`).send({ pinned: true })).status).toBe(200);
    const updated = await got;
    expect(updated.pinned).toBeTruthy();
    expect(updated.starred).toBe(true);
  });
});
