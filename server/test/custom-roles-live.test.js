import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, connectSocket, waitForEvent } from './helpers.js';
import { attachSocket } from '../src/socket.js';

// Live updates for custom roles: online users see a role badge change without reloading, even when they share no
// private conversation with the holder (badges also show in the site-wide chats). The first account is the owner.

let httpServer;
let io;
let app;
let base;
const openSockets = [];
let owner;
let holder;
let viewer;

const connectAs = (u) => connectSocket(base, { extraHeaders: { cookie: `sc_token=${u.token}` } }).then((s) => { openSockets.push(s); return s; });
const forHolder = (pred) => (p) => p.id === holder.user.id && pred(p);
const staffIds = async () => (await io.in('staff').fetchSockets()).map((s) => s.data.userId);

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer);
  app = createApp({ io });
  attachSocket(io);
  httpServer.on('request', app);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${httpServer.address().port}`;
  owner = await makeUser(app, { prefix: 'crlo' });
  holder = await makeUser(app, { prefix: 'crlh' });
  viewer = await makeUser(app, { prefix: 'crlv' });
});

afterAll(async () => {
  for (const s of openSockets) s.close();
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => httpServer.close(() => resolve()));
});

describe('custom role live updates', () => {
  it('assign, restyle and remove reach online users and keep the staff room in sync', async () => {
    const sv = await connectAs(viewer);
    const sh = await connectAs(holder);
    const created = await owner.agent.post('/api/admin/custom-roles')
      .send({ name: 'Helper', symbol: '★', color: '#3366ff', permissions: ['review_flags'] });
    expect(created.status).toBe(201);
    const roleId = created.body.role.id;
    const hasRole = (p) => (p.customRoles ?? []).some((r) => r.id === roleId);

    // Assign: the viewer (no shared conversation) gets the badge, the holder gets their new permissions.
    const seen = waitForEvent(sv, 'user:updated', { predicate: forHolder(hasRole) });
    const account = waitForEvent(sh, 'account:updated', { predicate: (p) => p.permissions.includes('review_flags') });
    expect((await owner.agent.post(`/api/admin/users/${holder.user.id}/custom-roles`).send({ roleId })).status).toBe(201);
    expect((await seen).customRoles.find((r) => r.id === roleId)).toMatchObject({ name: 'Helper', color: '#3366ff' });
    await account;
    expect(await staffIds()).toContain(holder.user.id);

    // Restyle: name/colour changes are pushed to everyone online.
    const restyled = waitForEvent(sv, 'user:updated', {
      predicate: forHolder((p) => p.customRoles?.some((r) => r.id === roleId && r.color === '#ff0000' && r.name === 'Guide')),
    });
    expect((await owner.agent.patch(`/api/admin/custom-roles/${roleId}`).send({ name: 'Guide', color: '#ff0000' })).status).toBe(200);
    await restyled;

    // Remove: the badge disappears and the holder leaves the staff room.
    const removed = waitForEvent(sv, 'user:updated', { predicate: forHolder((p) => !hasRole(p)) });
    expect((await owner.agent.delete(`/api/admin/users/${holder.user.id}/custom-roles/${roleId}`)).status).toBe(200);
    await removed;
    expect(await staffIds()).not.toContain(holder.user.id);

    // Delete: holders lose the badge too.
    expect((await owner.agent.post(`/api/admin/users/${holder.user.id}/custom-roles`).send({ roleId })).status).toBe(201);
    const gone = waitForEvent(sv, 'user:updated', { predicate: forHolder((p) => !hasRole(p)) });
    expect((await owner.agent.delete(`/api/admin/custom-roles/${roleId}`)).status).toBe(204);
    await gone;
  });
});
