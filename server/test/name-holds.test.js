import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';

// The AI is mocked: names containing AIMEDPLACEHOLDER get a medium verdict, AILOWPLACEHOLDER a low one (allowed).
// The word filter uses a benign placeholder blocklist entry (FILTERPLACEHOLDER). No real filter words appear here.
vi.mock('../src/ai-providers.js', async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    anyProviderConfigured: () => true,
    classifyBatch: vi.fn(async (items) => {
      const verdicts = new Map();
      for (const it of items) {
        if (/AIMEDPLACEHOLDER/i.test(it.text)) verdicts.set(it.id, { violation: true, categories: ['harassment'], severity: 'medium', reason: 'placeholder' });
        else if (/AILOWPLACEHOLDER/i.test(it.text)) verdicts.set(it.id, { violation: true, categories: ['harassment'], severity: 'low', reason: 'placeholder' });
        else verdicts.set(it.id, { violation: false, categories: [], severity: 'none', reason: '' });
      }
      return { verdicts, provider: 'mock', model: 'mock' };
    }),
  };
});

const { createApp, makeUser, uniq, PASSWORD, createDM } = await import('./helpers.js');
const { db } = await import('../src/db.js');
const { setSetting } = await import('../src/settings.js');
const { holdName } = await import('../src/name-holds.js');

const app = createApp();
let owner;
beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'nhown' });
  expect(owner.user.role).toBe('owner');
});
beforeEach(() => {
  setSetting('moderation_enabled', true);
  setSetting('blocklist', [{ id: 'bl_test', pattern: 'FILTERPLACEHOLDER', isRegex: false, action: 'flag', severity: 'medium' }]);
});

const signup = (displayName, username = uniq('nh')) =>
  request(app).post('/api/auth/register').send({ username, password: PASSWORD, displayName });
const hold = (userId) => holdName(null, userId, { severity: 'medium', reason: 'test', source: 'filter' });

describe('name checks on register and rename', () => {
  it('rejects a name the word filter or the AI (medium) fails, allows low severity', async () => {
    const a = await signup('the FILTERPLACEHOLDER one');
    expect(a.status).toBe(400);
    expect(a.body.error).toMatch(/Pick a different name/);
    expect((await signup('AIMEDPLACEHOLDER')).status).toBe(400);
    expect((await signup('Friendly', `x_filterplaceholder_${Math.floor(Math.random() * 1e4)}`)).status).toBe(400); // handle split on _
    expect((await signup('AILOWPLACEHOLDER')).status).toBe(201);
    expect((await signup('Perfectly fine')).status).toBe(201);
  });

  it('skips the AI when moderation is off (filter still applies)', async () => {
    setSetting('moderation_enabled', false);
    expect((await signup('AIMEDPLACEHOLDER')).status).toBe(201);
    expect((await signup('FILTERPLACEHOLDER')).status).toBe(400);
  });

  it('rejects a failing rename with a message and keeps the old name', async () => {
    const u = await makeUser(app, { prefix: 'nhr' });
    const res = await u.agent.patch('/api/users/me').send({ displayName: 'AIMEDPLACEHOLDER' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Pick a different name/);
    expect(db.prepare('SELECT display_name FROM users WHERE id = ?').get(u.user.id).display_name).toBe(u.user.displayName);
    expect((await u.agent.patch('/api/users/me').send({ displayName: 'New nice name' })).status).toBe(200);
  });
});

describe('name holds', () => {
  it('hides a held account from others, limits it to renaming, and lifts on a passing rename', async () => {
    const a = await makeUser(app, { prefix: 'nha' });
    const b = await makeUser(app, { prefix: 'nhb' });
    const dm = await createDM(a, b);
    await b.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'hi' });
    hold(b.user.id);

    // Others see "Hidden user" without the handle.
    const prof = await a.agent.get(`/api/users/${b.user.id}`);
    expect(prof.body.user.displayName).toBe('Hidden user');
    expect(prof.body.user.username).toBe('');
    const msgs = await a.agent.get(`/api/conversations/${dm.id}/messages`);
    const list = msgs.body.messages ?? msgs.body;
    expect(JSON.stringify(list)).not.toContain(b.user.username);
    const search = await a.agent.get('/api/users/search').query({ q: b.user.username });
    expect(search.body.users.map((x) => x.id)).not.toContain(b.user.id);

    // The account itself sees its real name and the hold.
    const me = await b.agent.get('/api/auth/me');
    expect(me.body.user.nameHeld).toBe(true);
    expect(me.body.user.displayName).toBe(b.user.displayName);

    // Writes are refused; renaming other fields is refused.
    const send = await b.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'still here' });
    expect(send.status).toBe(403);
    expect(send.body.code).toBe('name_held');
    expect((await b.agent.patch('/api/users/me').send({ bio: 'x' })).status).toBe(403);
    // A failing rename keeps the hold; a passing one lifts it.
    expect((await b.agent.patch('/api/users/me').send({ displayName: 'AIMEDPLACEHOLDER' })).status).toBe(400);
    const ok = await b.agent.patch('/api/users/me').send({ displayName: 'Brand new name' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.nameHeld).toBe(false);
    expect((await a.agent.get(`/api/users/${b.user.id}`)).body.user.displayName).toBe('Brand new name');
    expect((await b.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'back' })).status).toBe(201);
    // Name flags never count as strikes.
    expect(db.prepare('SELECT strikes FROM users WHERE id = ?').get(b.user.id).strikes).toBe(0);
  });

  it('staff see held accounts with real names, can approve or reset; audit entries are written', async () => {
    const u = await makeUser(app, { prefix: 'nhs' });
    hold(u.user.id);
    const list = await owner.agent.get('/api/admin/users').query({ filter: 'name_held' });
    const row = list.body.users.find((x) => x.id === u.user.id);
    expect(row.displayName).toBe(u.user.displayName);
    expect(row.nameHeldAt).toBeTypeOf('number');
    const flags = await owner.agent.get('/api/admin/flags');
    expect(flags.body.flags.some((f) => f.user.id === u.user.id && f.categories.includes('name'))).toBe(true);

    const ap = await owner.agent.post(`/api/admin/users/${u.user.id}/name-hold/approve`);
    expect(ap.status).toBe(200);
    expect(ap.body.user.nameHeldAt).toBeNull();
    expect(db.prepare("SELECT status FROM moderation_flags WHERE user_id = ? AND model LIKE 'name-check%'").get(u.user.id).status).toBe('dismissed');

    hold(u.user.id);
    const rs = await owner.agent.post(`/api/admin/users/${u.user.id}/name-hold/reset`);
    expect(rs.status).toBe(200);
    expect(rs.body.user.username).toMatch(/^user\d+/);
    expect(rs.body.user.displayName).toBe(`User ${u.user.id}`);
    const actions = db.prepare("SELECT action FROM audit_log WHERE target_id = ? AND action LIKE 'user.name%'").all(u.user.id).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['user.name_hold', 'user.name_hold_approved', 'user.name_reset', 'user.name_hold_reset']));
  });

  it('dismissing the name flag from the queue approves the name', async () => {
    const u = await makeUser(app, { prefix: 'nhq' });
    const flag = hold(u.user.id);
    expect((await owner.agent.post(`/api/admin/flags/${flag.id}/review`).send({ action: 'dismiss' })).status).toBe(200);
    expect(db.prepare('SELECT name_held_at FROM users WHERE id = ?').get(u.user.id).name_held_at).toBeNull();
  });

  it('owner scan checks accounts in batches with a cursor and holds the ones that fail', async () => {
    const bad = await makeUser(app, { prefix: 'nhx' });
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run('AIMEDPLACEHOLDER', bad.user.id);
    const mod = await makeUser(app, { prefix: 'nhm' });
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(mod.user.id);
    expect((await mod.agent.post('/api/admin/name-holds/scan').send({})).status).toBe(403);

    let cursor = 0;
    let held = 0;
    let rounds = 0;
    do {
      const r = await owner.agent.post('/api/admin/name-holds/scan').send({ cursor });
      expect(r.status).toBe(200);
      expect(r.body.checked).toBeLessThanOrEqual(25);
      held += r.body.held;
      cursor = r.body.nextCursor;
      rounds++;
    } while (cursor != null && rounds < 50);
    expect(held).toBeGreaterThanOrEqual(1);
    expect(db.prepare('SELECT name_held_at FROM users WHERE id = ?').get(bad.user.id).name_held_at).not.toBeNull();
    expect(db.prepare('SELECT name_held_at FROM users WHERE id = ?').get(owner.user.id).name_held_at).toBeNull();
  });
});

describe('name locks', () => {
  it('owner can lock and unlock; a locked user cannot rename but staff still can', async () => {
    const u = await makeUser(app, { prefix: 'nhl' });
    const lock = await owner.agent.post(`/api/admin/users/${u.user.id}/name-lock`).send({ locked: true });
    expect(lock.status).toBe(200);
    expect(lock.body.user.nameLocked).toBe(true);
    expect((await u.agent.get('/api/auth/me')).body.user.nameLocked).toBe(true);
    const r = await u.agent.patch('/api/users/me').send({ displayName: 'Changed' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('Your name has been locked by staff.');
    expect((await u.agent.patch('/api/users/me').send({ bio: 'other fields still fine' })).status).toBe(200);
    expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ displayName: 'Staff picked' })).status).toBe(200);
    expect((await owner.agent.post(`/api/admin/users/${u.user.id}/name-lock`).send({ locked: false })).status).toBe(200);
    expect((await u.agent.patch('/api/users/me').send({ displayName: 'Mine again' })).status).toBe(200);
    const actions = db.prepare("SELECT action FROM audit_log WHERE target_id = ? AND action IN ('user.name_locked','user.name_unlocked')").all(u.user.id).map((x) => x.action);
    expect(actions).toEqual(['user.name_locked', 'user.name_unlocked']);
  });

  it('needs lock_names (default off for admins) and respects rank', async () => {
    const admin = await makeUser(app, { prefix: 'nhad' });
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.user.id);
    const user = await makeUser(app, { prefix: 'nhus' });
    const denied = await admin.agent.post(`/api/admin/users/${user.user.id}/name-lock`).send({ locked: true });
    expect(denied.status).toBe(403);
    expect(denied.body.permission).toBe('lock_names');
    const perms = await owner.agent.get('/api/admin/settings');
    const adminPerms = perms.body.role_permissions?.admin ?? perms.body.rolePermissions?.admin;
    const patch = await owner.agent.patch('/api/admin/settings').send({ role_permissions: { admin: [...adminPerms, 'lock_names'] } });
    expect(patch.status).toBe(200);
    expect((await admin.agent.post(`/api/admin/users/${user.user.id}/name-lock`).send({ locked: true })).status).toBe(200);
    expect((await admin.agent.post(`/api/admin/users/${owner.user.id}/name-lock`).send({ locked: true })).status).toBe(403);
    const sa = await admin.agent.get(`/api/users/${user.user.id}/staff-actions`);
    expect(sa.body.actions).toContain('lock_name');
  });
});
