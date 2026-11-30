import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, uniq, connectSocket, waitForEvent } from './helpers.js';
import { attachSocket } from '../src/socket.js';
import { db } from '../src/db.js';

// Bookmarks ("Saved": private per-user saved messages) and the replies counts / sheet endpoint.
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
  await makeUser(app, { prefix: 'bmroot' }); // first account = site owner; keep the test users ordinary
});
afterAll(async () => {
  for (const s of sockets) s.close();
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => httpServer.close(() => resolve()));
});

const msgs = (convId) => `/api/conversations/${convId}/messages`;
const post = (u, convId, payload) => u.agent.post(msgs(convId)).send(payload);
const save = (u, id) => u.agent.put(`/api/messages/${id}/bookmark`);
const unsave = (u, id) => u.agent.delete(`/api/messages/${id}/bookmark`);
const savedIds = async (u) => {
  const res = await u.agent.get('/api/bookmarks');
  expect(res.status).toBe(200);
  return res.body.bookmarks.map((b) => b.message.id);
};
async function newGroup(owner, others = []) {
  const res = await owner.agent.post('/api/conversations').send({ type: 'group', name: uniq('grp'), memberIds: others.map((o) => o.user.id) });
  expect(res.status).toBe(201);
  return res.body.conversation;
}
async function socketFor(u) {
  const s = await connectSocket(base, { extraHeaders: { cookie: `sc_token=${u.token}` } });
  sockets.push(s);
  return s;
}

describe('bookmarks', () => {
  it('saves and unsaves; private to the saver; listed newest-saved first with savedAt', async () => {
    const a = await makeUser(app, { prefix: 'bm1' });
    const b = await makeUser(app, { prefix: 'bm1b' });
    const dm = await createDM(a, b);
    const m1 = (await post(a, dm.id, { body: 'first' })).body.message;
    const m2 = (await post(b, dm.id, { body: 'second' })).body.message;

    const r1 = await save(b, m2.id);
    expect(r1.status).toBe(200);
    expect(r1.body.message.bookmarked).toBe(true);
    await save(b, m1.id);
    expect((await save(b, m1.id)).status).toBe(200); // idempotent

    const list = await b.agent.get('/api/bookmarks');
    expect(list.body.bookmarks.map((x) => x.message.id)).toEqual([m1.id, m2.id]);
    expect(typeof list.body.bookmarks[0].savedAt).toBe('number');
    expect(list.body.bookmarks[0].message.body).toBe('first');
    expect(list.body.hasMore).toBe(false);

    // Private: the other member sees no bookmark flag and an empty list.
    expect(await savedIds(a)).toEqual([]);
    const forA = await a.agent.get(msgs(dm.id));
    expect(forA.body.messages.every((m) => m.bookmarked === false)).toBe(true);
    const forB = await b.agent.get(msgs(dm.id));
    expect(forB.body.messages.find((m) => m.id === m1.id).bookmarked).toBe(true);

    const r2 = await unsave(b, m1.id);
    expect(r2.status).toBe(200);
    expect(r2.body.message.bookmarked).toBe(false);
    expect(await savedIds(b)).toEqual([m2.id]);
  });

  it("can't bookmark a message in a chat you're not in; unknown ids 404; deleted messages 400", async () => {
    const a = await makeUser(app, { prefix: 'bm2' });
    const b = await makeUser(app, { prefix: 'bm2b' });
    const outsider = await makeUser(app, { prefix: 'bm2o' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'secret' })).body.message;
    expect((await save(outsider, m.id)).status).toBe(403);
    expect((await unsave(outsider, m.id)).status).toBe(403);
    expect(await savedIds(outsider)).toEqual([]);
    expect((await save(a, 999999999)).status).toBe(404);
    expect((await a.agent.put('/api/messages/abc/bookmark')).status).toBe(400);
    await a.agent.delete(`${msgs(dm.id)}/${m.id}`);
    expect((await save(a, m.id)).status).toBe(400);
  });

  it('the list hides messages you lost access to: left the chat, or the message was deleted', async () => {
    const owner = await makeUser(app, { prefix: 'bm3' });
    const member = await makeUser(app, { prefix: 'bm3m' });
    const g = await newGroup(owner, [member]);
    const kept = (await post(owner, g.id, { body: 'kept' })).body.message;
    const doomed = (await post(owner, g.id, { body: 'doomed' })).body.message;
    const dm = await createDM(member, owner);
    const inDm = (await post(owner, dm.id, { body: 'dm one' })).body.message;
    for (const id of [kept.id, doomed.id, inDm.id]) expect((await save(member, id)).status).toBe(200);
    expect(await savedIds(member)).toEqual([inDm.id, doomed.id, kept.id]);

    await owner.agent.delete(`${msgs(g.id)}/${doomed.id}`);
    expect(await savedIds(member)).toEqual([inDm.id, kept.id]);
    // Deleting a message also clears its bookmarks.
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE message_id = ?').get(doomed.id).n).toBe(0);

    await member.agent.delete(`/api/conversations/${g.id}/members/${member.user.id}`);
    expect(await savedIds(member)).toEqual([inDm.id]);
  });

  it('paginates with the savedAt + id cursor', async () => {
    const a = await makeUser(app, { prefix: 'bm4' });
    const b = await makeUser(app, { prefix: 'bm4b' });
    const dm = await createDM(a, b);
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const m = (await post(a, dm.id, { body: `p${i}` })).body.message;
      ids.push(m.id);
      await save(a, m.id);
    }
    // Same savedAt for all three: the message id breaks the tie.
    db.prepare('UPDATE bookmarks SET created_at = 1000 WHERE user_id = ?').run(a.user.id);
    const first = await a.agent.get('/api/bookmarks?limit=2');
    expect(first.body.bookmarks.map((x) => x.message.id)).toEqual([ids[2], ids[1]]);
    expect(first.body.hasMore).toBe(true);
    const last = first.body.bookmarks[1];
    const second = await a.agent.get(`/api/bookmarks?limit=2&before=${last.savedAt}&beforeId=${last.message.id}`);
    expect(second.body.bookmarks.map((x) => x.message.id)).toEqual([ids[0]]);
    expect(second.body.hasMore).toBe(false);
  });

  it("deleting the account removes that user's bookmarks (cascade)", async () => {
    const a = await makeUser(app, { prefix: 'bm5' });
    const b = await makeUser(app, { prefix: 'bm5b' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'x' })).body.message;
    await save(b, m.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?').get(b.user.id).n).toBe(1);
    db.prepare('DELETE FROM users WHERE id = ?').run(b.user.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?').get(b.user.id).n).toBe(0);
  });

  it("syncs the saver's other tabs with message:updated", async () => {
    const a = await makeUser(app, { prefix: 'bm6' });
    const b = await makeUser(app, { prefix: 'bm6b' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'sync me' })).body.message;
    const s = await socketFor(a);
    const got = waitForEvent(s, 'message:updated', { predicate: (p) => p.id === m.id });
    await save(a, m.id);
    expect((await got).bookmarked).toBe(true);
  });
});

describe('reply counts and the replies sheet', () => {
  it('replyCount ignores deleted replies; the replies endpoint is members-only', async () => {
    const a = await makeUser(app, { prefix: 'rc1' });
    const b = await makeUser(app, { prefix: 'rc1b' });
    const outsider = await makeUser(app, { prefix: 'rc1o' });
    const dm = await createDM(a, b);
    const parent = (await post(a, dm.id, { body: 'parent' })).body.message;
    const r1 = (await post(b, dm.id, { body: 'one', replyToId: parent.id })).body.message;
    await post(a, dm.id, { body: 'two', replyToId: parent.id });
    const countOf = async () => (await a.agent.get(msgs(dm.id))).body.messages.find((m) => m.id === parent.id).replyCount;
    expect(await countOf()).toBe(2);
    await b.agent.delete(`${msgs(dm.id)}/${r1.id}`);
    expect(await countOf()).toBe(1);
    const thread = await b.agent.get(`${msgs(dm.id)}/${parent.id}/replies`);
    expect(thread.status).toBe(200);
    expect(thread.body.messages.filter((m) => !m.deleted).map((m) => m.body)).toEqual(['two']);
    expect((await outsider.agent.get(`${msgs(dm.id)}/${parent.id}/replies`)).status).toBe(403);
  });

  it('pushes message:replies with the new count when a reply is sent or deleted', async () => {
    const a = await makeUser(app, { prefix: 'rc2' });
    const b = await makeUser(app, { prefix: 'rc2b' });
    const dm = await createDM(a, b);
    const parent = (await post(a, dm.id, { body: 'parent' })).body.message;
    const s = await socketFor(a);
    const isParent = (p) => p.messageId === parent.id;

    let next = waitForEvent(s, 'message:replies', { predicate: isParent });
    const reply = (await post(b, dm.id, { body: 'hi', replyToId: parent.id })).body.message;
    expect(await next).toEqual({ conversationId: dm.id, messageId: parent.id, replyCount: 1 });

    next = waitForEvent(s, 'message:replies', { predicate: isParent });
    await b.agent.delete(`${msgs(dm.id)}/${reply.id}`);
    expect((await next).replyCount).toBe(0);
  });
});
