import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, uniq, PASSWORD } from './helpers.js';
import { db } from '../src/db.js';

let app;
beforeAll(async () => { app = createApp(); await makeUser(app, { prefix: 'refroot' }); });

const join = async (ref, agent = request.agent(app)) => {
  const username = uniq('ref');
  const r = await agent.post('/api/auth/register').send({ username, password: PASSWORD, ref });
  expect(r.status).toBe(201);
  return { agent, id: r.body.user.id };
};
const talk = (id, n = 5) => {
  const conv = db.prepare('SELECT conversation_id AS c FROM conversation_members WHERE user_id = ? LIMIT 1').get(id).c;
  for (let i = 0; i < n; i++) db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, 'hi', ?, 'user')").run(conv, id, Date.now());
};
const mine = async (u) => (await u.agent.get('/api/referrals')).body;

describe('member invites and credits', () => {
  it('pays both sides once, only after the friend has sent 5 messages', async () => {
    const a = await join();
    const { code } = await mine(a);
    expect((await request(app).get(`/api/referrals/code/${code}`)).body.inviter.displayName).toBeTruthy();
    const b = await join(code);
    expect((await mine(a)).friends[0].status).toBe('pending');
    talk(b.id, 4);
    expect((await mine(a)).credits).toBe(0);
    talk(b.id, 1);
    expect((await mine(b)).credits).toBe(50);
    expect((await mine(b)).invitedBy.id).toBe(a.id);
    expect((await mine(a)).credits).toBe(125); // 100 + the Plus One achievement
    expect((await mine(a)).credits).toBe(125);
    expect((await mine(a)).top.some((t) => t.user.id === a.id && t.earned === 125)).toBe(true);
  });

  it('earns nothing for a second account on a device that already has one', async () => {
    const a = await join();
    const { code } = await mine(a);
    const alt = await join(code, a.agent); // same cookie jar = same device
    talk(alt.id);
    const again = request.agent(app);
    await again.post('/api/auth/login').send({ username: db.prepare('SELECT username FROM users WHERE id = ?').get(a.id).username, password: PASSWORD });
    const me = (await again.get('/api/referrals')).body;
    expect(me.credits).toBe(0);
    expect(me.friends[0].status).toBe('same_device');
  });

  it('ignores a bad code', async () => { expect((await mine(await join('nope999'))).invitedBy).toBe(null); });

  it('sells effects: no overspending, no double charge, free re-equip', async () => {
    const a = await join();
    const { code } = await mine(a);
    const b = await join(code); talk(b.id);
    expect((await mine(a)).credits).toBe(125);
    const set = (body) => a.agent.post('/api/referrals/effect').send(body);
    expect((await set({ effect: 'glow' })).status).toBe(403);
    expect((await set({ effect: 'gold', buy: true })).status).toBe(402);
    const r = await set({ effect: 'glow', buy: true });
    expect([r.status, r.body.credits, r.body.user.pfpEffect]).toEqual([200, 75, 'glow']);
    expect((await set({ effect: null })).body.credits).toBe(75);
    expect((await set({ effect: 'glow', buy: true })).body.credits).toBe(75);
  });

  it('keeps an effect the owner gave for free', async () => {
    const a = await join();
    db.prepare("UPDATE users SET pfp_effect = 'gold' WHERE id = ?").run(a.id);
    await a.agent.post('/api/referrals/effect').send({ effect: null });
    expect((await a.agent.post('/api/referrals/effect').send({ effect: 'gold' })).status).toBe(200);
  });

  it('pays stat achievements once and sells themes without counting them toward ULTRA', async () => {
    const a = await join();
    talk(a.id, 10); // Icebreaker
    let m = await mine(a);
    expect(m.credits).toBe(25);
    expect(m.achievements.find((x) => x.id === 'peach')).toMatchObject({ done: true, reward: 25 });
    expect((await mine(a)).credits).toBe(25);
    const buy = (theme) => a.agent.post('/api/referrals/theme').send({ theme });
    const wear = (theme) => a.agent.patch('/api/users/me').send({ theme });
    expect((await buy('sakura')).status).toBe(402);
    expect((await buy('ultra')).status).toBe(402); // ULTRA is for sale, but not on 25 credits
    expect((await wear('sakura')).status).toBeGreaterThanOrEqual(400);
    db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'invite', 'x', 500, 1)").run(a.id);
    const before = (await a.agent.get('/api/themes')).body.themes.find((t) => t.id === 'ultra').progress;
    expect((await buy('sakura')).status).toBe(200);
    m = (await buy('sakura')).body; // second purchase is free
    expect(m.credits).toBe(25 + 500 + 25 - 200);
    expect((await buy('sunset')).body.credits).toBe(m.credits - 150);
    expect((await wear('sakura')).status).toBe(200);
    expect((await a.agent.get('/api/themes')).body.themes.find((t) => t.id === 'ultra').progress).toBe(before);
    expect(m.achievements.find((x) => x.id === 'cr500').done).toBe(true); // lifetime, not balance
  });

  it('leaves people who are not discoverable off the leaderboard', async () => {
    const a = await join(); talk(a.id, 10); await mine(a);
    db.prepare('UPDATE users SET discoverable = 0 WHERE id = ?').run(a.id);
    db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'invite', 'y', 9999, 1)").run(a.id);
    expect((await mine(a)).top.some((t) => t.user.id === a.id)).toBe(false);
  });
});
