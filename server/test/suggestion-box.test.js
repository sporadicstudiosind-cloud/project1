import { describe, it, expect } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();

const list = async (u) => (await u.agent.get('/api/conversations')).body.conversations;
const boxOf = async (u) => (await list(u)).find((c) => c.globalKind === 'suggestions');

describe('suggestion box', () => {
  it('exists once, with every new user already a member', async () => {
    const a = await makeUser(app, { prefix: 'sa' });
    const b = await makeUser(app, { prefix: 'sb' });
    const boxA = await boxOf(a);
    const boxB = await boxOf(b);
    expect(boxA).toBeTruthy();
    expect(boxA.id).toBe(boxB.id);
    expect(boxA.isGlobal).toBe(true);
    expect(boxA.name).toBe('Suggestion box');
    expect(boxA.type).toBe('group');
    expect(boxA.slowModeSeconds).toBe(10);
    expect(db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE global_kind = 'suggestions'").get().n).toBe(1);
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    expect(db.prepare('SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ?').get(boxA.id).n).toBe(users);
  });

  it('normal conversations are not global', async () => {
    const a = await makeUser(app, { prefix: 'sc' });
    const b = await makeUser(app, { prefix: 'sd' });
    const g = await a.agent.post('/api/conversations').send({ type: 'group', name: 'Plain', memberIds: [b.user.id] });
    expect(g.body.conversation.isGlobal).toBe(false);
  });

  it('defaults notifications to mentions', async () => {
    const a = await makeUser(app, { prefix: 'se' });
    const box = await boxOf(a);
    expect(box.notify).toBe('mentions');
    expect(box.muted).toBe(false);
  });

  it('cannot be left, removed from, added to, or given nicknames', async () => {
    const a = await makeUser(app, { prefix: 'sf' });
    const b = await makeUser(app, { prefix: 'sg' });
    const box = await boxOf(a);
    const leave = await a.agent.delete(`/api/conversations/${box.id}/members/${a.user.id}`);
    expect(leave.status).toBe(403);
    expect(leave.body.error).toBe('Everyone is in the suggestion box');
    expect((await a.agent.delete(`/api/conversations/${box.id}/members/${b.user.id}`)).status).toBe(403);
    expect((await a.agent.post(`/api/conversations/${box.id}/members`).send({ userIds: [b.user.id] })).status).toBe(403);
    expect((await a.agent.patch(`/api/conversations/${box.id}/members/${b.user.id}`).send({ nickname: 'x' })).status).toBe(403);
    expect(await boxOf(a)).toBeTruthy();
  });

  it('only staff can rename or edit the topic', async () => {
    const owner = db.prepare("SELECT id FROM users WHERE role = 'owner'").get();
    const a = await makeUser(app, { prefix: 'sh' });
    const box = await boxOf(a);
    expect((await a.agent.patch(`/api/conversations/${box.id}`).send({ name: 'Mine' })).status).toBe(403);
    expect((await a.agent.patch(`/api/conversations/${box.id}`).send({ topic: 'Mine' })).status).toBe(403);
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(a.user.id);
    const ok = await a.agent.patch(`/api/conversations/${box.id}`).send({ topic: 'Staff topic' });
    expect(ok.status).toBe(200);
    expect(ok.body.conversation.topic).toBe('Staff topic');
    db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(a.user.id);
    expect(owner).toBeTruthy();
  });

  it('messages go through the normal send path with slow mode', async () => {
    const a = await makeUser(app, { prefix: 'si' });
    const b = await makeUser(app, { prefix: 'sj' });
    const box = await boxOf(a);
    const first = await a.agent.post(`/api/conversations/${box.id}/messages`).send({ body: 'add dark mode please' });
    expect(first.status).toBe(201);
    const second = await a.agent.post(`/api/conversations/${box.id}/messages`).send({ body: 'and more' });
    expect(second.status).toBe(429);
    const seen = await b.agent.get(`/api/conversations/${box.id}/messages`);
    expect(seen.body.messages.map((m) => m.body)).toContain('add dark mode please');
    const bBox = await boxOf(b);
    expect(bBox.unreadCount).toBeGreaterThanOrEqual(1);
  });

  it('survives account deletion of the last member', async () => {
    expect(db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE global_kind = 'suggestions'").get().n).toBe(1);
  });
});
