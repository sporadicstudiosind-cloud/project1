import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, connectSocket, waitForEvent, expectNoEvent } from './helpers.js';
import { attachSocket, spectatorIds } from '../src/socket.js';
import { db } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { defaultRolePermissions } from '../src/permissions.js';

// Live spectating (spectate_conversations + the owner's spectating_enabled switch): history over HTTP, live events
// over the socket after spectate:join, nothing after spectate:leave, invisible to members, audited.

let httpServer;
let io;
let app;
let base;
const openSockets = [];
let owner, admin, mod, alice, bob, carol;
let dm, grp;

const BASE = '/api/admin/conversations';
const post = (u, conv, body) => u.agent.post(`/api/conversations/${conv.id}/messages`).send({ body });
const spectateRows = (convId, adminId) => db.prepare(`SELECT details FROM audit_log WHERE action = 'conversation.spectate'
  AND target_type = 'conversation' AND target_id = ? AND admin_id = ?`).all(convId, adminId);

async function connectAs(user) {
  const s = await connectSocket(base, { extraHeaders: { cookie: `sc_token=${user.token}` } });
  openSockets.push(s);
  return s;
}
async function withRole(prefix, role) {
  const u = await makeUser(app, { prefix });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}
/** Opens the spectate session over HTTP, then joins it on the socket; resolves with the spectate:status reply. */
async function join(socket, conversationId) {
  const status = waitForEvent(socket, 'spectate:status', { predicate: (p) => p.conversationId === conversationId });
  socket.emit('spectate:join', { conversationId });
  return status;
}

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer);
  app = createApp({ io });
  attachSocket(io);
  httpServer.on('request', app);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${httpServer.address().port}`;

  owner = await makeUser(app, { prefix: 'spown' });
  admin = await withRole('spadm', 'admin');
  mod = await withRole('spmod', 'mod');
  alice = await makeUser(app, { prefix: 'spali', displayName: 'Alice Spec' });
  bob = await makeUser(app, { prefix: 'spbob', displayName: 'Bob Spec' });
  carol = await makeUser(app, { prefix: 'spcar', displayName: 'Carol Spec' });
  dm = await createDM(alice, bob);
  grp = (await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Spec club', memberIds: [bob.user.id, carol.user.id] })).body.conversation;
  await post(alice, dm, 'first secret');
  await post(bob, dm, 'second secret');
  await post(alice, grp, 'group hello');
});

afterAll(async () => {
  for (const s of openSockets) s.close();
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => httpServer.close(() => resolve()));
});

describe('permission and setting', () => {
  it('admins hold spectate_conversations by default, mods do not', () => {
    expect(defaultRolePermissions().admin).toContain('spectate_conversations');
    expect(defaultRolePermissions().mod).not.toContain('spectate_conversations');
  });

  it('refuses a mod by default, over HTTP and on the socket', async () => {
    const res = await mod.agent.get(`${BASE}/${dm.id}/spectate`);
    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('spectate_conversations');
    const s = await connectAs(mod);
    const status = await join(s, dm.id);
    expect(status).toMatchObject({ active: false });
    expect(spectatorIds(dm.id)).not.toContain(mod.user.id);
    // The list and overview do not offer the action either.
    setSetting('role_permissions', { admin: defaultRolePermissions().admin, mod: [...defaultRolePermissions().mod, 'view_conversations'] });
    expect((await mod.agent.get(`${BASE}/browse`)).body.canSpectate).toBe(false);
    expect((await mod.agent.get(`${BASE}/${dm.id}/overview`)).body.canSpectate).toBe(false);
    setSetting('role_permissions', defaultRolePermissions());
  });

  it('refuses everyone but the owner while spectating_enabled is off', async () => {
    expect((await admin.agent.patch('/api/admin/settings').send({ spectating_enabled: false })).status).toBe(403); // owner only
    expect((await owner.agent.patch('/api/admin/settings').send({ spectating_enabled: false })).status).toBe(200);
    const res = await admin.agent.get(`${BASE}/${dm.id}/spectate`);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/turned off/);
    expect((await admin.agent.get(`${BASE}/browse`)).body.canSpectate).toBe(false);
    expect((await owner.agent.get(`${BASE}/${dm.id}/spectate`)).status).toBe(200);
    expect((await owner.agent.patch('/api/admin/settings').send({ spectating_enabled: true })).status).toBe(200);
    expect((await admin.agent.get(`${BASE}/browse`)).body.canSpectate).toBe(true);
  });

  it('refuses members (they open the chat normally)', async () => {
    const res = await alice.agent.get(`${BASE}/${dm.id}/spectate`);
    expect(res.status).toBe(403); // plain users have no console at all
    const general = db.prepare("SELECT id FROM conversations WHERE global_kind = 'general'").get();
    expect((await admin.agent.get(`${BASE}/${general.id}/spectate`)).status).toBe(409);
  });
});

describe('spectating a DM', () => {
  let s;

  it('loads history as normal serialized messages and writes one audit row', async () => {
    const before = spectateRows(dm.id, admin.user.id).length;
    const res = await admin.agent.get(`${BASE}/${dm.id}/spectate`);
    expect(res.status).toBe(200);
    expect(res.body.conversation).toMatchObject({ id: dm.id, type: 'dm' });
    expect(res.body.conversation.members.map((m) => m.id).sort()).toEqual([alice.user.id, bob.user.id].sort());
    expect(res.body.messages.map((m) => m.body)).toEqual(['first secret', 'second secret']);
    expect(res.body.messages[0]).toMatchObject({ conversationId: dm.id, userId: alice.user.id, reactions: [] });
    expect(res.body.hasMore).toBe(false);
    expect(spectateRows(dm.id, admin.user.id).length).toBe(before + 1);
    // Throttled: reopening within the hour does not add another row; paging never does.
    await admin.agent.get(`${BASE}/${dm.id}/spectate`);
    await admin.agent.get(`${BASE}/${dm.id}/spectate`).query({ before: res.body.messages[1].id });
    expect(spectateRows(dm.id, admin.user.id).length).toBe(before + 1);
    // No membership row was created.
    expect(db.prepare('SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(dm.id, admin.user.id).n).toBe(0);
    // ...and the spectated conversation is not in the admin's own list.
    const mine = await admin.agent.get('/api/conversations');
    expect(mine.body.conversations.map((c) => c.id)).not.toContain(dm.id);
  });

  it('joining needs the audited open first', async () => {
    const s2 = await connectAs(admin);
    const status = await join(s2, grp.id); // never opened over HTTP
    expect(status).toMatchObject({ active: false, error: expect.stringMatching(/admin console/) });
  });

  it('receives new, edited, reacted and deleted messages live after joining', async () => {
    s = await connectAs(admin);
    expect(await join(s, dm.id)).toMatchObject({ conversationId: dm.id, active: true });
    expect(spectatorIds(dm.id)).toEqual([admin.user.id]);

    const created = waitForEvent(s, 'message:new', { predicate: (m) => m.conversationId === dm.id });
    const sent = (await post(alice, dm, 'live one')).body.message;
    expect((await created).body).toBe('live one');

    const edited = waitForEvent(s, 'message:updated', { predicate: (m) => m.id === sent.id && m.editedAt });
    expect((await alice.agent.patch(`/api/conversations/${dm.id}/messages/${sent.id}`).send({ body: 'live one (edited)' })).status).toBe(200);
    expect((await edited).body).toBe('live one (edited)');

    const reacted = waitForEvent(s, 'message:updated', { predicate: (m) => m.id === sent.id && m.reactions.length > 0 });
    expect((await bob.agent.post(`/api/conversations/${dm.id}/messages/${sent.id}/reactions`).send({ emoji: '👍' })).status).toBeLessThan(300);
    expect((await reacted).reactions[0]).toMatchObject({ emoji: '👍', userIds: [bob.user.id] });

    const deleted = waitForEvent(s, 'message:updated', { predicate: (m) => m.id === sent.id && m.deleted });
    expect((await alice.agent.delete(`/api/conversations/${dm.id}/messages/${sent.id}`)).status).toBeLessThan(300);
    expect((await deleted).body).toBe('');
  });

  it('is invisible to members: not in members, read receipts or typing', async () => {
    const conv = (await alice.agent.get(`/api/conversations/${dm.id}`)).body.conversation;
    expect(conv.members.map((m) => m.id)).not.toContain(admin.user.id);
    // The spectator cannot mark read, report delivery or type: all member-only.
    const last = db.prepare('SELECT MAX(id) AS id FROM messages WHERE conversation_id = ?').get(dm.id).id;
    expect((await admin.agent.post(`/api/conversations/${dm.id}/read`).send({ messageId: last })).status).toBeGreaterThanOrEqual(400);
    const aliceSocket = await connectAs(alice);
    const quiet = Promise.all([expectNoEvent(aliceSocket, 'typing'), expectNoEvent(aliceSocket, 'conversation:delivered'), expectNoEvent(aliceSocket, 'conversation:read')]);
    s.emit('typing', { conversationId: dm.id, isTyping: true });
    s.emit('message:delivered', { conversationId: dm.id, messageId: last });
    await quiet;
    const members = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(dm.id).map((r) => r.user_id);
    expect(members).not.toContain(admin.user.id);
    // Bob reading is still streamed to the spectator (members' receipts, not the spectator's own).
    const read = waitForEvent(s, 'conversation:read', { predicate: (p) => p.conversationId === dm.id && p.userId === bob.user.id });
    await bob.agent.post(`/api/conversations/${dm.id}/read`).send({ messageId: last });
    await read;
  });

  it('stops receiving after leaving', async () => {
    const left = waitForEvent(s, 'spectate:status', { predicate: (p) => p.conversationId === dm.id && p.active === false });
    s.emit('spectate:leave', { conversationId: dm.id });
    await left;
    expect(spectatorIds(dm.id)).toEqual([]);
    const none = expectNoEvent(s, 'message:new', 500);
    await post(bob, dm, 'after leave');
    await none;
  });

  it('ends the session when the permission is taken away', async () => {
    expect(await join(s, dm.id)).toMatchObject({ active: true });
    const ended = waitForEvent(s, 'spectate:status', { predicate: (p) => p.conversationId === dm.id && p.active === false });
    const rp = defaultRolePermissions();
    expect((await owner.agent.patch('/api/admin/settings').send({ role_permissions: { admin: rp.admin.filter((k) => k !== 'spectate_conversations') } })).status).toBe(200);
    expect((await ended).error).toMatch(/permission/);
    expect(spectatorIds(dm.id)).toEqual([]);
    expect((await owner.agent.patch('/api/admin/settings').send({ role_permissions: { admin: rp.admin } })).status).toBe(200);
  });

  it('ends every non-owner session when the owner turns spectating off', async () => {
    expect(await join(s, dm.id)).toMatchObject({ active: true });
    const ended = waitForEvent(s, 'spectate:status', { predicate: (p) => p.active === false });
    expect((await owner.agent.patch('/api/admin/settings').send({ spectating_enabled: false })).status).toBe(200);
    expect((await ended).error).toMatch(/turned off/);
    expect((await owner.agent.patch('/api/admin/settings').send({ spectating_enabled: true })).status).toBe(200);
  });

  it('records the spectate session in the audit log', async () => {
    const res = await owner.agent.get('/api/admin/audit').query({ action: 'conversation.spectate' });
    expect(res.status).toBe(200);
    const entry = res.body.entries.find((e) => e.targetType === 'conversation' && e.targetId === dm.id && e.admin?.id === admin.user.id);
    expect(entry).toMatchObject({ action: 'conversation.spectate' });
  });
});
