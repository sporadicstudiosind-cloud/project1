import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';

const app = createApp();
let owner, admin, a, b;

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'sown' }); // first account = owner
  admin = await makeUser(app, { prefix: 'sadm' });
  a = await makeUser(app, { prefix: 'susa' });
  b = await makeUser(app, { prefix: 'susb' });
  expect((await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' })).status).toBe(200);
  const conv = (await a.agent.post('/api/conversations').send({ type: 'dm', userId: b.user.id })).body.conversation;
  const m1 = (await a.agent.post(`/api/conversations/${conv.id}/messages`).send({ body: 'hello there' })).body.message;
  await a.agent.post(`/api/conversations/${conv.id}/messages`).send({ body: 'second message' });
  await a.agent.post(`/api/conversations/${conv.id}/messages`).send({ body: '/flip' });
  await b.agent.post(`/api/conversations/${conv.id}/messages/${m1.id}/reactions`).send({ emoji: '👍' });
});

describe('per-user statistics (owner only)', () => {
  it('returns real counts for a user', async () => {
    const res = await owner.agent.get(`/api/admin/users/${a.user.id}/stats`);
    expect(res.status).toBe(200);
    expect(res.body.messages).toMatchObject({ total: 3, last7: 3, last30: 3, commands: 1 });
    expect(res.body.reactions).toMatchObject({ given: 0, received: 1 });
    expect(res.body.social).toMatchObject({ people: 1, dms: 1 });
    expect(res.body.daily).toHaveLength(14);
    expect(res.body.daily.at(-1).count).toBe(3);
    expect(Array.isArray(res.body.badges)).toBe(true);
  });
  it('is hidden from admins, mods and users', async () => {
    expect((await admin.agent.get(`/api/admin/users/${a.user.id}/stats`)).status).toBe(403);
    expect((await a.agent.get(`/api/admin/users/${b.user.id}/stats`)).status).toBe(403);
  });
  it('404s for an unknown user', async () => {
    expect((await owner.agent.get('/api/admin/users/999999/stats')).status).toBe(404);
  });
});
