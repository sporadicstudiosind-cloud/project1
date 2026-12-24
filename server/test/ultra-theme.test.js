import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';

// ULTRA effects are bought with credits (or a staff gift). Meeting every achievement fills its progress, not its lock.
// Stats are seeded straight into the test DB: one user meets all 17, one meets 8 of 17.
const app = createApp();
const ULTRA_REQ = { stat: 'all', count: 17, label: 'Unlock every other achievement' };
let owner;

beforeAll(async () => { owner = await makeUser(app, { prefix: 'ulo' }); }); // first account = owner

const themesOf = async (u) => (await u.agent.get('/api/themes')).body.themes;
const ultraOf = async (u) => (await themesOf(u)).find((t) => t.id === 'ultra');
const grant = (userId, themeId) => owner.agent.post(`/api/admin/users/${userId}/themes`).send({ themeId, granted: true });
const DAY = 86400000;

/** Inserts `n` user messages into a conversation; the first `replies` (after the first) reply to it, `gifs` are GIFs, the first `reactions` get a reaction from the user. */
function seedMessages(userId, convId, { n, replies = 0, gifs = 0, reactions = 0 }) {
  const ins = db.prepare("INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, created_at, kind) VALUES (?, ?, 'x', ?, ?, ?, 'user')");
  const react = db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)');
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < n; i++) {
    const replyTo = i > 0 && i <= replies ? ids[0] : null;
    const url = i < gifs ? 'https://static.klipy.com/g.gif' : null;
    ids.push(Number(ins.run(convId, userId, replyTo, url, now).lastInsertRowid));
  }
  for (let i = 0; i < reactions; i++) react.run(ids[i], userId, 'x', now);
}
const ageDays = (userId, days) => db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(Date.now() - days * DAY, userId);

// Every stat-based theme met: 2500 messages, 25 replies, 10 GIFs, 100 reactions, 10+ people, 3 group chats, 60+ days.
async function makeFullUser() {
  const u = await makeUser(app, { prefix: 'ulf' });
  const crowd = [];
  for (let i = 0; i < 25; i++) crowd.push((await makeUser(app, { prefix: 'ulc' })).user.id);
  const big = (await u.agent.post('/api/conversations').send({ type: 'group', name: 'Big', memberIds: crowd })).body.conversation;
  for (const name of ['Two', 'Three']) {
    const res = await u.agent.post('/api/conversations').send({ type: 'group', name, memberIds: [crowd[0]] });
    expect(res.status).toBe(201);
  }
  seedMessages(u.user.id, big.id, { n: 2500, replies: 25, gifs: 10, reactions: 100 });
  ageDays(u.user.id, 61);
  return u;
}

describe('ULTRA theme', () => {
  it('is locked by default, last in the list, with its requirement and zero progress', async () => {
    const u = await makeUser(app, { prefix: 'ull' });
    const all = await themesOf(u);
    expect(all.at(-1).id).toBe('ultra');
    expect(all.find((t) => t.id === 'ultra')).toMatchObject({
      name: 'ULTRA', unlocked: false, granted: false, progress: 0,
      requirement: ULTRA_REQ, achievement: { title: 'Ascended', emoji: '💎' },
    });
    // The count is the number of other achievements, so "X / N" stays honest if the catalog changes.
    expect(all.filter((t) => t.requirement && t.requirement.stat !== 'shop' && t.id !== 'ultra').length).toBe(ULTRA_REQ.count);
  });

  it('refuses to be set on the profile or in a chat until unlocked', async () => {
    const u = await makeUser(app, { prefix: 'ulr' });
    const other = await makeUser(app, { prefix: 'uls' });
    const dm = await createDM(u, other);
    const me = await u.agent.patch('/api/users/me').send({ theme: 'ultra' });
    expect(me.status).toBe(403);
    expect(me.body.error).toBe('That theme is still locked');
    const chat = await u.agent.patch(`/api/conversations/${dm.id}`).send({ theme: 'ultra' });
    expect(chat.status).toBe(403);
    expect((await u.agent.get('/api/auth/me')).body.user.theme).toBeNull();
  });

  it('is bought with credits: every achievement fills the progress but does not unlock it', async () => {
    const u = await makeFullUser();
    const ultra = await ultraOf(u);
    expect(ultra).toMatchObject({ unlocked: false, progress: 17, price: 2500, requirement: ULTRA_REQ });
    expect((await u.agent.patch('/api/users/me').send({ theme: 'ultra' })).status).toBe(403);
    const wear = (scene) => u.agent.patch('/api/users/me').send({ prefs: { ultra: scene } });
    const buy = (theme) => u.agent.post('/api/referrals/theme').send({ theme });
    expect((await wear('aurora')).status).toBe(403);
    db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'grant', 'seed', 4000, 1)").run(u.user.id);
    expect((await buy('ultra-aurora')).status).toBe(200);
    expect((await wear('aurora')).status).toBe(200);
    expect((await wear('liquid')).status).toBe(403); // each effect is its own purchase
    expect((await wear('off')).status).toBe(200);
    expect((await buy('ultra')).status).toBe(200);
    expect((await wear('liquid')).status).toBe(200);
    expect((await u.agent.patch('/api/users/me').send({ theme: 'ultra-aurora' })).status).toBe(403); // an effect is not a theme
  });

  it('progress counts the achievements met (stats and grants), and stays locked short of all of them', async () => {
    const u = await makeUser(app, { prefix: 'ulp' });
    const other = await makeUser(app, { prefix: 'ulq' });
    const dm = await createDM(u, other);
    // 2500 messages meets the seven message-based themes: sunset, peach, lagoon, midnight, neon, space, deepsea.
    // (People also counts the shared rooms a user has posted in, so the check compares against the unlocked themes.)
    seedMessages(u.user.id, dm.id, { n: 2500 });
    const others = (all) => all.filter((t) => t.requirement && t.requirement.stat !== 'shop' && t.id !== 'ultra');
    let all = await themesOf(u);
    let ultra = all.find((t) => t.id === 'ultra');
    expect(ultra.unlocked).toBe(false);
    expect(ultra.progress).toBe(others(all).filter((t) => t.unlocked).length);
    expect(ultra.progress).toBeGreaterThanOrEqual(7);
    expect(ultra.progress).toBeLessThan(ULTRA_REQ.count);
    const before = ultra.progress;
    // A staff grant counts as earned, so it adds one to progress (retro: 25 reactions, never made here).
    await grant(u.user.id, 'retro');
    all = await themesOf(u);
    ultra = all.find((t) => t.id === 'ultra');
    expect(all.find((t) => t.id === 'retro')).toMatchObject({ unlocked: true, granted: true });
    expect(ultra).toMatchObject({ unlocked: false, progress: before + 1 });
    expect((await u.agent.patch('/api/users/me').send({ theme: 'ultra' })).status).toBe(403);
  });

  it('a staff grant of Ultra itself unlocks it', async () => {
    const u = await makeUser(app, { prefix: 'ulg' });
    expect((await ultraOf(u)).unlocked).toBe(false);
    await grant(u.user.id, 'ultra');
    expect(await ultraOf(u)).toMatchObject({ unlocked: true, granted: true, progress: 17 });
    for (const ultra of ['aurora', 'particles', 'parallax', 'liquid']) expect((await u.agent.patch('/api/users/me').send({ prefs: { ultra } })).status).toBe(200);
    expect((await u.agent.patch('/api/users/me').send({ theme: 'ultra' })).status).toBe(200);
  });

  it('a chat only offers Ultra when every member has unlocked it', async () => {
    const full = await makeUser(app, { prefix: 'ulf' });
    await grant(full.user.id, 'ultra');
    const locked = await makeUser(app, { prefix: 'ulk' });
    const dm = await createDM(full, locked);
    const opts = (await full.agent.get(`/api/conversations/${dm.id}/themes`)).body;
    expect(opts.themes.find((t) => t.id === 'ultra').availableForAll).toBe(false);
    expect((await full.agent.patch(`/api/conversations/${dm.id}`).send({ theme: 'ultra' })).status).toBe(403);
    await grant(locked.user.id, 'ultra');
    expect((await full.agent.patch(`/api/conversations/${dm.id}`).send({ theme: 'ultra' })).status).toBe(200);
  });
});
