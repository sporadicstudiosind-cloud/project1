import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();
let owner, admin, mod, mod2, alice, bob, carol, dave;

const board = async (u) => (await u.agent.get('/api/leaderboard')).body;
const hide = (who, id, hidden = true) => who.agent.post(`/api/admin/users/${id}/leaderboard`).send({ hidden });
const setMsgs = (userId, n) => {
  const conv = db.prepare("INSERT INTO conversations(type, name, created_by, created_at, updated_at) VALUES ('group','lb',?,?,?)").run(userId, 1, 1).lastInsertRowid;
  const ins = db.prepare("INSERT INTO messages(conversation_id, user_id, body, created_at) VALUES (?,?,?,?)");
  for (let i = 0; i < n; i++) ins.run(conv, userId, 'm', Date.now());
};

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'lbo' });
  admin = await makeUser(app, { prefix: 'lba' });
  mod = await makeUser(app, { prefix: 'lbm' });
  mod2 = await makeUser(app, { prefix: 'lbn' });
  alice = await makeUser(app, { prefix: 'lbal' });
  bob = await makeUser(app, { prefix: 'lbbo' });
  carol = await makeUser(app, { prefix: 'lbc' });
  dave = await makeUser(app, { prefix: 'lbd' });
  expect((await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' })).status).toBe(200);
  for (const m of [mod, mod2]) expect((await owner.agent.patch(`/api/admin/users/${m.user.id}`).send({ role: 'mod' })).status).toBe(200);
});

describe('leaderboard', () => {
  it('ranks by achievements then messages, with badges', async () => {
    setMsgs(alice.user.id, 120); // Warming Up (50) + Chatterbox (100)
    setMsgs(bob.user.id, 60);    // Warming Up
    setMsgs(carol.user.id, 70);  // Warming Up; more messages than bob
    const b = await board(dave);
    const ids = b.entries.map((e) => e.user.id);
    expect(ids.indexOf(alice.user.id)).toBeLessThan(ids.indexOf(carol.user.id));
    expect(ids.indexOf(carol.user.id)).toBeLessThan(ids.indexOf(bob.user.id));
    const a = b.entries.find((e) => e.user.id === alice.user.id);
    expect(a.achievements).toBe(2);
    expect(a.messages).toBe(120);
    expect(a.badges).toEqual(['🌇', '🐠']);
    expect(b.me.rank).toBe(b.entries.findIndex((e) => e.user.id === dave.user.id) + 1 || b.me.rank);
    expect(b.entries.length).toBeLessThanOrEqual(25);
  });

  it('counts staff-granted achievements', async () => {
    const before = (await board(dave)).entries.find((e) => e.user.id === dave.user.id)?.achievements ?? 0;
    expect((await admin.agent.post(`/api/admin/users/${dave.user.id}/themes`).send({ themeId: 'neon', granted: true })).status).toBe(200);
    const b = await board(dave);
    expect(b.me.achievements).toBe(before + 1);
    expect(b.entries.find((e) => e.user.id === dave.user.id).badges).toContain('🌃');
  });

  it('excludes banned users', async () => {
    expect((await board(dave)).entries.some((e) => e.user.id === bob.user.id)).toBe(true);
    db.prepare('UPDATE users SET banned_at = ? WHERE id = ?').run(Date.now(), bob.user.id);
    expect((await board(dave)).entries.some((e) => e.user.id === bob.user.id)).toBe(false);
    db.prepare('UPDATE users SET banned_at = NULL WHERE id = ?').run(bob.user.id);
  });

  it('mod can hide a lower-ranked user, who then disappears and has no rank; unhide restores', async () => {
    expect((await hide(mod, alice.user.id)).status).toBe(200);
    expect((await board(dave)).entries.some((e) => e.user.id === alice.user.id)).toBe(false);
    const mine = await board(alice);
    expect(mine.me.rank).toBeNull();
    expect(mine.me.achievements).toBe(2);
    const log = (await owner.agent.get('/api/admin/audit').query({ page: 1 })).body.entries;
    expect(log.find((e) => e.action === 'user.leaderboard_hide')).toBeTruthy();
    expect((await hide(mod, alice.user.id, false)).status).toBe(200);
    expect((await board(dave)).entries.some((e) => e.user.id === alice.user.id)).toBe(true);
  });

  it('a plain user cannot hide anyone', async () => {
    expect((await hide(dave, carol.user.id)).status).toBe(403);
  });

  it('respects the hierarchy', async () => {
    expect((await hide(mod, mod2.user.id)).status).toBe(403);   // equal rank
    expect((await hide(mod, admin.user.id)).status).toBe(403);  // superior
    expect((await hide(mod, mod.user.id)).status).toBe(403);    // self
    expect((await hide(admin, mod.user.id)).status).toBe(200);  // admin over mod
    expect((await hide(admin, mod.user.id, false)).status).toBe(200);
    expect((await hide(owner, admin.user.id)).status).toBe(200);
    expect((await hide(owner, admin.user.id, false)).status).toBe(200);
    expect((await hide(mod, 999999)).status).toBe(404);
  });
});
