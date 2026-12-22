import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();
let owner, admin, admin2, user;

const grant = (who, id, themeId, granted = true) => who.agent.post(`/api/admin/users/${id}/themes`).send({ themeId, granted });
const themesOf = async (u) => (await u.agent.get('/api/themes')).body.themes;
const audit = async () => (await owner.agent.get('/api/admin/audit').query({ page: 1 })).body.entries;

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'gown' }); // first account = owner
  admin = await makeUser(app, { prefix: 'gadm' });
  admin2 = await makeUser(app, { prefix: 'gadn' });
  user = await makeUser(app, { prefix: 'gusr' });
  for (const a of [admin, admin2]) expect((await owner.agent.patch(`/api/admin/users/${a.user.id}`).send({ role: 'admin' })).status).toBe(200);
});

describe('manual theme grants', () => {
  it('grants a locked theme, which then counts as unlocked and complete', async () => {
    const before = (await themesOf(user)).find((t) => t.id === 'neon');
    expect(before).toMatchObject({ unlocked: false, granted: false });
    const res = await grant(admin, user.user.id, 'neon');
    expect(res.status).toBe(200);
    expect(res.body.grantedThemes).toEqual(['neon']);
    const t = (await themesOf(user)).find((x) => x.id === 'neon');
    expect(t).toMatchObject({ unlocked: true, granted: true, progress: 500 });
    expect((await user.agent.patch('/api/users/me').send({ theme: 'neon' })).status).toBe(200);
    expect((await audit()).find((e) => e.action === 'user.theme_grant')).toBeTruthy();
    const detail = await owner.agent.get(`/api/admin/users/${user.user.id}`);
    expect(detail.body.user.grantedThemes).toEqual(['neon']);
  });

  it('revoking the current theme resets it to Auto', async () => {
    const res = await grant(admin, user.user.id, 'neon', false);
    expect(res.body.grantedThemes).toEqual([]);
    const me = (await user.agent.get('/api/auth/me')).body.user;
    expect(me.theme).toBeNull();
    expect((await themesOf(user)).find((t) => t.id === 'neon').unlocked).toBe(false);
  });

  it('revoking a non-current theme keeps the current one', async () => {
    await grant(admin, user.user.id, 'mono');
    await grant(admin, user.user.id, 'royal');
    await user.agent.patch('/api/users/me').send({ theme: 'royal' });
    expect((await grant(admin, user.user.id, 'mono', false)).body.grantedThemes).toEqual(['royal']);
    expect((await user.agent.get('/api/auth/me')).body.user.theme).toBe('royal');
    await grant(admin, user.user.id, 'royal', false);
  });

  it('rejects unknown and free themes, and non-staff', async () => {
    expect((await grant(admin, user.user.id, 'nope')).status).toBe(400);
    expect((await grant(admin, user.user.id, 'ocean')).status).toBe(400);
    expect((await grant(user, user.user.id, 'neon')).status).toBe(403);
  });

  it('enforces hierarchy: admin cannot grant to peers, owner or self; owner can to anyone incl. self', async () => {
    expect((await grant(admin, admin2.user.id, 'neon')).status).toBe(403);
    expect((await grant(admin, owner.user.id, 'neon')).status).toBe(403);
    expect((await grant(admin, admin.user.id, 'neon')).status).toBe(403);
    expect((await grant(owner, admin.user.id, 'neon')).status).toBe(200);
    const self = await grant(owner, owner.user.id, 'neon');
    expect(self.status).toBe(200);
    expect(self.body.grantedThemes).toEqual(['neon']);
    expect(db.prepare('SELECT granted_themes FROM users WHERE id = ?').get(owner.user.id).granted_themes).toBe('["neon"]');
  });
});

describe('achievements and badges', () => {
  it('lists new themes with achievements', async () => {
    const ts = await themesOf(user);
    for (const id of ['matcha', 'lagoon', 'cherry', 'candy', 'space', 'ember']) expect(ts.find((t) => t.id === id)).toBeTruthy();
    expect(ts.find((t) => t.id === 'matcha').requirement).toBeNull();
    expect(ts.find((t) => t.id === 'lagoon')).toMatchObject({ requirement: { stat: 'messages', count: 100 }, achievement: { title: 'Chatterbox', emoji: '🐠' } });
    for (const t of ts.filter((x) => x.requirement && x.requirement.stat !== 'shop')) expect(t.achievement.emoji).toBeTruthy();
  });

  it('shows earned badges on the public profile via grant and stats', async () => {
    const pid = user.user.id;
    const get = async () => (await owner.agent.get(`/api/users/${pid}`)).body.badges;
    await grant(admin, pid, 'space');
    expect(await get()).toContain('🚀');
    await grant(admin, pid, 'space', false);
    expect(await get()).not.toContain('🚀');
    db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(Date.now() - 40 * 86400000, pid);
    expect(await get()).toEqual(expect.arrayContaining(['🔥', '👑']));
  });
});

describe('achievement themes (peach, glacier, lavender, midnight, golden, deepsea)', () => {
  const NEW = { peach: ['messages', 10], glacier: ['replies', 25], lavender: ['gifs', 10], midnight: ['messages', 250], golden: ['days', 60], deepsea: ['messages', 2500] };
  const insMsg = (convId, userId, extra = {}) => db.prepare(
    "INSERT INTO messages (conversation_id, user_id, body, created_at, kind, reply_to_id, attachment_url) VALUES (?, ?, 'x', ?, 'user', ?, ?)",
  ).run(convId, userId, Date.now(), extra.reply ?? null, extra.url ?? null);

  it('are listed after the existing themes with requirements and achievements', async () => {
    const t = await themesOf(user);
    expect(t.slice(-7, -1).map((x) => x.id)).toEqual(Object.keys(NEW));
    expect(t.at(-1).id).toBe('ultra');
    for (const [id, [stat, count]] of Object.entries(NEW)) {
      const x = t.find((y) => y.id === id);
      expect(x.requirement).toMatchObject({ stat, count });
      expect(x.achievement.title && x.achievement.emoji).toBeTruthy();
      expect(x.unlocked).toBe(false);
    }
  });

  it('unlock at their thresholds, counting replies, GIFs and days', async () => {
    const u = await makeUser(app, { prefix: 'gthr' });
    const v = await makeUser(app, { prefix: 'gthv' });
    const conv = await createDM(u, v);
    const first = Number(insMsg(conv.id, v.user.id).lastInsertRowid);
    for (let i = 0; i < 9; i++) insMsg(conv.id, u.user.id);
    let t = await themesOf(u);
    expect(t.find((x) => x.id === 'peach')).toMatchObject({ unlocked: false, progress: 9 });
    insMsg(conv.id, u.user.id);
    expect((await themesOf(u)).find((x) => x.id === 'peach')).toMatchObject({ unlocked: true, progress: 10 });

    for (let i = 0; i < 24; i++) insMsg(conv.id, u.user.id, { reply: first });
    expect((await themesOf(u)).find((x) => x.id === 'glacier')).toMatchObject({ unlocked: false, progress: 24 });
    insMsg(conv.id, u.user.id, { reply: first });
    expect((await themesOf(u)).find((x) => x.id === 'glacier').unlocked).toBe(true);
    // Deleted replies and other people's replies do not count.
    const stats = (await u.agent.get('/api/themes')).body.stats;
    expect(stats.replies).toBe(25);
    expect(stats.gifs).toBe(0);

    for (let i = 0; i < 9; i++) insMsg(conv.id, u.user.id, { url: 'https://static.klipy.com/g.gif' });
    insMsg(conv.id, u.user.id, { url: '/uploads/photo.png' });
    expect((await themesOf(u)).find((x) => x.id === 'lavender')).toMatchObject({ unlocked: false, progress: 9 });
    insMsg(conv.id, u.user.id, { url: 'https://static.klipy.com/h.gif' });
    expect((await themesOf(u)).find((x) => x.id === 'lavender').unlocked).toBe(true);

    expect((await themesOf(u)).find((x) => x.id === 'golden').unlocked).toBe(false);
    db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(Date.now() - 60 * 86400000, u.user.id);
    expect((await themesOf(u)).find((x) => x.id === 'golden').unlocked).toBe(true);
    expect((await u.agent.patch('/api/users/me').send({ theme: 'golden' })).status).toBe(200);
  });
});
