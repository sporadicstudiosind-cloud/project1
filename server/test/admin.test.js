import request from 'supertest';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createApp, makeUser, createDM, PASSWORD } from './helpers.js';
import { db } from '../src/db.js';
import { recomputeStrikes } from '../src/moderation.js';

// Moderation module is owned by another worker; stub only testConnection so /settings/test is deterministic.
vi.mock('../src/moderation.js', async (importOriginal) => ({
  ...(await importOriginal()),
  testConnection: async () => ({ ok: true, model: 'test/model', latencyMs: 5 }),
}));

const app = createApp();

const KEY = 'sk-or-v1-test-abcdef1234567890wxyz';
const hintOf = (k) => `${k.slice(0, 6)}…${k.slice(-4)}`;

let admin;
let bob;
let carol;
let dave;
let erin;
let frank;
let grace;

const auditEntries = async () => {
  const r = await admin.agent.get('/api/admin/audit').query({ page: 1 });
  return r.body.entries;
};

function insertFlag({ messageId, userId, conversationId, severity = 'medium', source = 'ai', status = 'open', reporterId = null, body = 'flagged body' }) {
  return Number(db.prepare(`INSERT INTO moderation_flags
    (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, status, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    messageId, userId, conversationId, body, JSON.stringify(['harassment']), severity, 'test reason', source, reporterId, status, Date.now(),
  ).lastInsertRowid);
}
const hideRow = (messageId) => db.prepare("UPDATE messages SET hidden_at = ?, moderation_status = 'flagged' WHERE id = ?").run(Date.now(), messageId);
const hiddenAt = (messageId) => db.prepare('SELECT hidden_at FROM messages WHERE id = ?').get(messageId).hidden_at;

beforeAll(async () => {
  admin = await makeUser(app, { prefix: 'adm', displayName: 'Site Admin' });
  bob = await makeUser(app, { prefix: 'bob' });
  carol = await makeUser(app, { prefix: 'carol' });
  dave = await makeUser(app, { prefix: 'dave' });
  erin = await makeUser(app, { prefix: 'erin' });
  frank = await makeUser(app, { prefix: 'frank' });
  grace = await makeUser(app, { prefix: 'grace' });
});

describe('bootstrap', () => {
  it('first registered account is admin, later ones are users', () => {
    expect(admin.user.role).toBe('admin');
    expect(bob.user.role).toBe('user');
    expect(grace.user.role).toBe('user');
  });
});

describe('authorization', () => {
  const routes = [
    ['get', '/api/admin/stats'],
    ['get', '/api/admin/users'],
    ['get', '/api/admin/users/1'],
    ['patch', '/api/admin/users/1'],
    ['delete', '/api/admin/users/1'],
    ['post', '/api/admin/users/1/reset-password'],
    ['get', '/api/admin/conversations'],
    ['get', '/api/admin/conversations/1/messages'],
    ['delete', '/api/admin/messages/1'],
    ['post', '/api/admin/messages/1/hide'],
    ['get', '/api/admin/flags'],
    ['post', '/api/admin/flags/1/review'],
    ['get', '/api/admin/settings'],
    ['patch', '/api/admin/settings'],
    ['post', '/api/admin/settings/test'],
    ['get', '/api/admin/audit'],
    ['post', '/api/admin/broadcast'],
  ];

  it.each(routes)('%s %s returns 403 for a non-admin user', async (method, path) => {
    const res = await bob.agent[method](path).send({});
    expect(res.status).toBe(403);
  });

  it.each(routes)('%s %s returns 401 when not logged in', async (method, path) => {
    const res = await request(app)[method](path).send({});
    expect(res.status).toBe(401);
  });
});

describe('stats', () => {
  it('returns numeric counters', async () => {
    const res = await admin.agent.get('/api/admin/stats');
    expect(res.status).toBe(200);
    for (const key of ['users', 'bannedUsers', 'suspendedUsers', 'conversations', 'messages', 'messagesToday', 'openFlags', 'flagsToday', 'onlineUsers']) {
      expect(typeof res.body[key]).toBe('number');
    }
    expect(res.body.users).toBeGreaterThanOrEqual(7);
  });
});

describe('users list and detail', () => {
  it('lists users with pagination total', async () => {
    const res = await admin.agent.get('/api/admin/users');
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(7);
    expect(res.body.users.length).toBeLessThanOrEqual(50);
    const row = res.body.users.find((u) => u.id === bob.user.id);
    expect(row).toMatchObject({ username: bob.user.username, role: 'user', strikes: 0, messageCount: 0 });
    expect(row).toHaveProperty('createdAt');
    expect(row).toHaveProperty('bannedAt', null);
  });

  it('searches by username', async () => {
    const res = await admin.agent.get('/api/admin/users').query({ q: bob.user.username });
    expect(res.status).toBe(200);
    expect(res.body.users.map((u) => u.id)).toEqual([bob.user.id]);
  });

  it('filters admins only', async () => {
    const res = await admin.agent.get('/api/admin/users').query({ filter: 'admins' });
    expect(res.status).toBe(200);
    expect(res.body.users.every((u) => u.role === 'admin')).toBe(true);
    expect(res.body.users.map((u) => u.id)).toContain(admin.user.id);
  });

  it('returns an empty page past the end, with total', async () => {
    const res = await admin.agent.get('/api/admin/users').query({ page: 2 });
    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([]);
    expect(res.body.total).toBeGreaterThanOrEqual(7);
  });

  it('rejects an unknown filter and a page below 1', async () => {
    expect((await admin.agent.get('/api/admin/users').query({ filter: 'nope' })).status).toBe(400);
    expect((await admin.agent.get('/api/admin/users').query({ page: 0 })).status).toBe(400);
  });

  it('returns 404 for unknown user and 400 for a bad id', async () => {
    expect((await admin.agent.get('/api/admin/users/999999')).status).toBe(404);
    expect((await admin.agent.get('/api/admin/users/abc')).status).toBe(400);
  });

  it('updates display name', async () => {
    const res = await admin.agent.patch(`/api/admin/users/${bob.user.id}`).send({ displayName: 'Bobby' });
    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe('Bobby');
  });

  it('rejects unknown patch fields', async () => {
    const res = await admin.agent.patch(`/api/admin/users/${bob.user.id}`).send({ role: 'owner' });
    expect(res.status).toBe(400);
  });
});

describe('ban and unban', () => {
  it('bans a user: their session dies and login is refused', async () => {
    const res = await admin.agent.patch(`/api/admin/users/${grace.user.id}`).send({ banned: true, banReason: 'spam' });
    expect(res.status).toBe(200);
    expect(res.body.bannedAt).toEqual(expect.any(Number));
    expect(res.body.banReason).toBe('spam');

    // The token issued before the ban is revoked (token_version bumped). requireAuth checks the
    // token version before the banned flag, so this is 401 rather than 403.
    const me = await grace.agent.get('/api/auth/me');
    expect([401, 403]).toContain(me.status);

    const login = await request(app).post('/api/auth/login').send({ username: grace.user.username, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.error).toBe('This account has been banned');
    expect(login.body.reason).toBe('spam');
  });

  it('refuses to ban yourself or demote yourself', async () => {
    expect((await admin.agent.patch(`/api/admin/users/${admin.user.id}`).send({ banned: true })).status).toBe(400);
    expect((await admin.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'user' })).status).toBe(400);
    expect((await admin.agent.delete(`/api/admin/users/${admin.user.id}`)).status).toBe(400);
  });

  it('unban clears the ban and the user can log in again', async () => {
    const res = await admin.agent.patch(`/api/admin/users/${grace.user.id}`).send({ banned: false });
    expect(res.status).toBe(200);
    expect(res.body.bannedAt).toBeNull();
    expect(res.body.banReason).toBeNull();

    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ username: grace.user.username, password: PASSWORD });
    expect(login.status).toBe(200);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    grace.agent = agent; // the pre-ban session is dead; later tests use the new one
  });
});

describe('suspension', () => {
  let dmDaveBob;
  it('suspended user cannot post; lifting the suspension restores posting', async () => {
    dmDaveBob = await createDM(dave, bob);
    const until = Date.now() + 60 * 60 * 1000;
    const res = await admin.agent.patch(`/api/admin/users/${dave.user.id}`).send({ suspendedUntil: until });
    expect(res.status).toBe(200);
    expect(res.body.suspendedUntil).toBe(until);

    const blocked = await dave.agent.post(`/api/conversations/${dmDaveBob.id}/messages`).send({ body: 'hello' });
    expect(blocked.status).toBe(403);

    const lifted = await admin.agent.patch(`/api/admin/users/${dave.user.id}`).send({ suspendedUntil: null });
    expect(lifted.status).toBe(200);
    expect(lifted.body.suspendedUntil).toBeNull();
    const ok = await dave.agent.post(`/api/conversations/${dmDaveBob.id}/messages`).send({ body: 'hello again' });
    expect(ok.status).toBe(201);
  });
});

describe('roles', () => {
  it('promotes a user to admin and demotes them back', async () => {
    const promote = await admin.agent.patch(`/api/admin/users/${bob.user.id}`).send({ role: 'admin' });
    expect(promote.status).toBe(200);
    expect(promote.body.role).toBe('admin');
    expect((await bob.agent.get('/api/admin/stats')).status).toBe(200);

    // Bob (now an admin) demotes the original admin; Bob remains, so this is allowed.
    const demote = await bob.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'user' });
    expect(demote.status).toBe(200);
    expect((await admin.agent.get('/api/admin/stats')).status).toBe(403);

    // Restore the original admin and demote Bob again.
    expect((await bob.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' })).status).toBe(200);
    expect((await admin.agent.get('/api/admin/stats')).status).toBe(200);
    expect((await admin.agent.patch(`/api/admin/users/${bob.user.id}`).send({ role: 'user' })).status).toBe(200);
    expect((await bob.agent.get('/api/admin/stats')).status).toBe(403);
  });
});

describe('password reset', () => {
  it('resets a password, revoking the old session', async () => {
    const old = erin.agent;
    const res = await admin.agent.post(`/api/admin/users/${erin.user.id}/reset-password`).send({ newPassword: 'brandnew123' });
    expect(res.status).toBe(204);

    expect((await old.get('/api/auth/me')).status).toBe(401);
    const bad = await request(app).post('/api/auth/login').send({ username: erin.user.username, password: PASSWORD });
    expect(bad.status).toBe(401);
    const good = await request(app).post('/api/auth/login').send({ username: erin.user.username, password: 'brandnew123' });
    expect(good.status).toBe(200);
  });

  it('rejects a short new password', async () => {
    const res = await admin.agent.post(`/api/admin/users/${erin.user.id}/reset-password`).send({ newPassword: 'short' });
    expect(res.status).toBe(400);
  });
});

describe('conversations and messages', () => {
  let convBC;
  let msgSecret;
  let msgHidden;

  beforeAll(async () => {
    convBC = await createDM(bob, carol);
    const s = await bob.agent.post(`/api/conversations/${convBC.id}/messages`).send({ body: 'secret plan' });
    msgSecret = s.body.message.id;
    const h = await bob.agent.post(`/api/conversations/${convBC.id}/messages`).send({ body: 'visible?' });
    msgHidden = h.body.message.id;
  });

  it('admin lists all conversations with members', async () => {
    const res = await admin.agent.get('/api/admin/conversations').query({ q: carol.user.username });
    expect(res.status).toBe(200);
    const row = res.body.conversations.find((c) => c.id === convBC.id);
    expect(row).toBeDefined();
    expect(row.memberCount).toBe(2);
    expect(row.messageCount).toBeGreaterThanOrEqual(2);
    expect(row.members.map((m) => m.id).sort()).toEqual([bob.user.id, carol.user.id].sort());
  });

  it('admin reads a conversation they are not in (with bodies), audited once per hour', async () => {
    // Admin is not a member, so the normal endpoint refuses.
    expect((await admin.agent.get(`/api/conversations/${convBC.id}`)).status).toBe(403);

    const res = await admin.agent.get(`/api/admin/conversations/${convBC.id}/messages`).query({ limit: 50 });
    expect(res.status).toBe(200);
    expect(res.body.messages.find((m) => m.id === msgSecret).body).toBe('secret plan');

    const viewsAfterFirst = (await auditEntries()).filter((e) => e.action === 'view_conversation' && e.targetId === convBC.id);
    await admin.agent.get(`/api/admin/conversations/${convBC.id}/messages`);
    const viewsAfterSecond = (await auditEntries()).filter((e) => e.action === 'view_conversation' && e.targetId === convBC.id);
    expect(viewsAfterFirst.length).toBe(1);
    expect(viewsAfterSecond.length).toBe(1);
    expect(viewsAfterFirst[0].admin.id).toBe(admin.user.id);
  });

  it('admin can delete a message (soft delete)', async () => {
    const res = await admin.agent.delete(`/api/admin/messages/${msgSecret}`);
    expect(res.status).toBe(204);
    const list = await admin.agent.get(`/api/admin/conversations/${convBC.id}/messages`);
    const m = list.body.messages.find((x) => x.id === msgSecret);
    expect(m.deleted).toBe(true);
    expect(m.body).toBe('');
    expect((await auditEntries()).some((e) => e.action === 'message.delete' && e.targetId === msgSecret)).toBe(true);
  });

  it('hide hides the body from members; unhide restores it', async () => {
    const hide = await admin.agent.post(`/api/admin/messages/${msgHidden}/hide`).send({ hidden: true });
    expect(hide.status).toBe(200);
    expect(hide.body.message.moderation.hidden).toBe(true);

    // Carol (another member) sees it blanked; Bob (the author) still sees his own text, marked hidden.
    const asCarol = await carol.agent.get(`/api/conversations/${convBC.id}/messages`);
    const hiddenForCarol = asCarol.body.messages.find((m) => m.id === msgHidden);
    expect(hiddenForCarol.body).toBe('');
    expect(hiddenForCarol.moderation.hidden).toBe(true);
    const asBob = await bob.agent.get(`/api/conversations/${convBC.id}/messages`);
    const forAuthor = asBob.body.messages.find((m) => m.id === msgHidden);
    expect(forAuthor.body).toBe('visible?');
    expect(forAuthor.moderation.hidden).toBe(true);

    const asAdmin = await admin.agent.get(`/api/admin/conversations/${convBC.id}/messages`);
    expect(asAdmin.body.messages.find((m) => m.id === msgHidden).body).toBe('visible?');

    const unhide = await admin.agent.post(`/api/admin/messages/${msgHidden}/hide`).send({ hidden: false });
    expect(unhide.status).toBe(200);
    const after = await bob.agent.get(`/api/conversations/${convBC.id}/messages`);
    expect(after.body.messages.find((m) => m.id === msgHidden).body).toBe('visible?');
  });

  it('rejects a non-boolean hidden flag', async () => {
    const res = await admin.agent.post(`/api/admin/messages/${msgHidden}/hide`).send({ hidden: 'yes' });
    expect(res.status).toBe(400);
  });
});

describe('moderation flags', () => {
  let convCB;
  let msgA;
  let msgB;
  let msgC;
  let msgD;
  let fA;
  let fB;
  let fC;
  let fD1;
  let fD2;

  const carolStrikes = async () => (await admin.agent.get(`/api/admin/users/${carol.user.id}`)).body.user.strikes;

  beforeAll(async () => {
    convCB = await createDM(carol, bob);
    const post = async (body) => (await carol.agent.post(`/api/conversations/${convCB.id}/messages`).send({ body })).body.message.id;
    msgA = await post('flag me A');
    msgB = await post('flag me B');
    msgC = await post('reported C');
    msgD = await post('flag me D');
  });

  it('lists open flags with a hidden message snapshot', async () => {
    fA = insertFlag({ messageId: msgA, userId: carol.user.id, conversationId: convCB.id, severity: 'medium', body: 'flag me A' });
    hideRow(msgA);
    const res = await admin.agent.get('/api/admin/flags').query({ status: 'open' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(1);
    const flag = res.body.flags.find((f) => f.id === fA);
    expect(flag).toMatchObject({
      messageId: msgA, conversationId: convCB.id, body: 'flag me A', severity: 'medium', source: 'ai', status: 'open', messageHidden: true,
      categories: ['harassment'],
    });
    expect(flag.user.id).toBe(carol.user.id);
    expect(flag.reporter).toBeNull();
    expect(await carolStrikes()).toBe(0);
  });

  it('uphold a medium flag: stays hidden and adds a strike', async () => {
    const res = await admin.agent.post(`/api/admin/flags/${fA}/review`).send({ action: 'uphold' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('upheld');
    expect(res.body.reviewedBy).toBe(admin.user.id);
    expect(res.body.reviewedAt).toEqual(expect.any(Number));
    expect(res.body.messageHidden).toBe(true);
    expect(await carolStrikes()).toBe(1);
  });

  it('dismiss an upheld flag: message un-hidden, strike removed', async () => {
    const res = await admin.agent.post(`/api/admin/flags/${fA}/review`).send({ action: 'dismiss' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('dismissed');
    expect(res.body.messageHidden).toBe(false);
    expect(hiddenAt(msgA)).toBeNull();
    expect(await carolStrikes()).toBe(0);
  });

  it('low-severity flags never add a strike', async () => {
    fB = insertFlag({ messageId: msgB, userId: carol.user.id, conversationId: convCB.id, severity: 'low', body: 'flag me B' });
    hideRow(msgB);
    const up = await admin.agent.post(`/api/admin/flags/${fB}/review`).send({ action: 'uphold' });
    expect(up.status).toBe(200);
    expect(await carolStrikes()).toBe(0);
    const down = await admin.agent.post(`/api/admin/flags/${fB}/review`).send({ action: 'dismiss' });
    expect(down.status).toBe(200);
    expect(hiddenAt(msgB)).toBeNull();
  });

  it('an upheld user report hides the message and counts a strike; dismissing reverses both', async () => {
    fC = insertFlag({ messageId: msgC, userId: carol.user.id, conversationId: convCB.id, severity: 'medium', source: 'report', reporterId: bob.user.id, body: 'reported C' });
    expect(hiddenAt(msgC)).toBeNull(); // open reports do not hide anything
    recomputeStrikes(carol.user.id);
    expect(await carolStrikes()).toBe(0); // ...nor count as strikes until upheld
    const up = await admin.agent.post(`/api/admin/flags/${fC}/review`).send({ action: 'uphold' });
    expect(up.status).toBe(200);
    expect(up.body.reporter.id).toBe(bob.user.id);
    expect(hiddenAt(msgC)).not.toBeNull();
    expect(await carolStrikes()).toBe(1);

    const down = await admin.agent.post(`/api/admin/flags/${fC}/review`).send({ action: 'dismiss' });
    expect(down.status).toBe(200);
    expect(hiddenAt(msgC)).toBeNull();
    expect(await carolStrikes()).toBe(0);
  });

  it('dismissing one flag keeps the message hidden while another upheld AI flag remains', async () => {
    fD1 = insertFlag({ messageId: msgD, userId: carol.user.id, conversationId: convCB.id, severity: 'medium', status: 'upheld' });
    fD2 = insertFlag({ messageId: msgD, userId: carol.user.id, conversationId: convCB.id, severity: 'medium', status: 'open' });
    hideRow(msgD);

    const first = await admin.agent.post(`/api/admin/flags/${fD2}/review`).send({ action: 'dismiss' });
    expect(first.status).toBe(200);
    expect(hiddenAt(msgD)).not.toBeNull();
    expect(await carolStrikes()).toBe(1);

    const second = await admin.agent.post(`/api/admin/flags/${fD1}/review`).send({ action: 'dismiss' });
    expect(second.status).toBe(200);
    expect(hiddenAt(msgD)).toBeNull();
    expect(await carolStrikes()).toBe(0);
  });

  it('filters by status and validates input', async () => {
    const dismissed = await admin.agent.get('/api/admin/flags').query({ status: 'dismissed' });
    expect(dismissed.body.flags.every((f) => f.status === 'dismissed')).toBe(true);
    expect(dismissed.body.flags.map((f) => f.id)).toContain(fA);
    const all = await admin.agent.get('/api/admin/flags').query({ status: 'all' });
    expect(all.body.total).toBeGreaterThanOrEqual(dismissed.body.total);

    expect((await admin.agent.get('/api/admin/flags').query({ status: 'bogus' })).status).toBe(400);
    expect((await admin.agent.post(`/api/admin/flags/${fA}/review`).send({ action: 'nope' })).status).toBe(400);
    expect((await admin.agent.post('/api/admin/flags/999999/review').send({ action: 'uphold' })).status).toBe(404);
  });

  it('user detail includes flags and conversations', async () => {
    const res = await admin.agent.get(`/api/admin/users/${carol.user.id}`);
    expect(res.status).toBe(200);
    expect(res.body.flags.length).toBeGreaterThanOrEqual(4);
    expect(res.body.conversations.map((c) => c.id)).toContain(convCB.id);
  });
});

describe('settings', () => {
  it('GET never contains the raw key', async () => {
    const res = await admin.agent.get('/api/admin/settings');
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('openrouter_api_key');
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(res.body).toHaveProperty('openrouter_key_set');
  });

  it('PATCH sets the key; GET reports key_set and a hint only', async () => {
    const res = await admin.agent.patch('/api/admin/settings').send({ openrouter_api_key: KEY });
    expect(res.status).toBe(200);
    expect(res.body.openrouter_key_set).toBe(true);
    expect(res.body.openrouter_key_hint).toBe(hintOf(KEY));
    expect(JSON.stringify(res.body)).not.toContain(KEY);

    const got = await admin.agent.get('/api/admin/settings');
    expect(got.body.openrouter_key_set).toBe(true);
    expect(got.body.openrouter_key_hint).toBe(hintOf(KEY));
    expect(JSON.stringify(got.body)).not.toContain(KEY);
  });

  it('applies valid changes', async () => {
    const res = await admin.agent.patch('/api/admin/settings').send({
      moderation_mode: 'block', hide_flagged: false, strike_threshold: 2,
      moderation_model: 'openai/gpt-oss-safeguard-20b', suspension_hours: 12, ban_threshold: 5, registration_open: true,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      moderation_mode: 'block', hide_flagged: false, strike_threshold: 2,
      moderation_model: 'openai/gpt-oss-safeguard-20b', suspension_hours: 12, ban_threshold: 5,
    });
  });

  it('rejects invalid settings with 400', async () => {
    const bad = [
      { strike_threshold: 500 },
      { moderation_model: 'bad model!' },
      { moderation_mode: 'weird' },
      { foo: 'bar' },
      { announcement: 'x'.repeat(501) },
      { suspension_hours: 0 },
      { openrouter_api_key: 'k'.repeat(201) },
      { moderation_enabled: 'yes' },
    ];
    for (const body of bad) {
      const res = await admin.agent.patch('/api/admin/settings').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('a broadcast-style announcement is visible in /api/meta', async () => {
    const res = await admin.agent.patch('/api/admin/settings').send({ announcement: 'Scheduled maintenance' });
    expect(res.status).toBe(200);
    const meta = await request(app).get('/api/meta');
    expect(meta.body.announcement).toBe('Scheduled maintenance');
  });

  it('POST /settings/test returns the moderation connection result', async () => {
    const res = await admin.agent.post('/api/admin/settings/test');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, model: 'test/model' });
  });

  it('clearing the key with an empty string removes it', async () => {
    const res = await admin.agent.patch('/api/admin/settings').send({ openrouter_api_key: '' });
    expect(res.status).toBe(200);
    expect(res.body.openrouter_key_set).toBe(false);
    expect(res.body.openrouter_key_hint).toBe('');
    // Put it back for the audit assertions below.
    await admin.agent.patch('/api/admin/settings').send({ openrouter_api_key: KEY });
  });
});

describe('broadcast', () => {
  it('sets the announcement and rejects empty text', async () => {
    const res = await admin.agent.post('/api/admin/broadcast').send({ text: 'Hello everyone' });
    expect(res.status).toBe(200);
    expect((await request(app).get('/api/meta')).body.announcement).toBe('Hello everyone');
    expect((await admin.agent.post('/api/admin/broadcast').send({ text: '' })).status).toBe(400);
  });
});

describe('audit log', () => {
  it('records admin actions with pagination and never stores the API key', async () => {
    const res = await admin.agent.get('/api/admin/audit').query({ page: 1 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThan(0);
    expect(res.body.entries.length).toBeGreaterThan(0);
    const first = res.body.entries[0];
    expect(first).toMatchObject({ admin: { id: admin.user.id }, action: expect.any(String), createdAt: expect.any(Number) });
    expect(first).toHaveProperty('details');

    const actions = new Set(db.prepare('SELECT DISTINCT action FROM audit_log').all().map((r) => r.action));
    for (const a of ['user.ban', 'user.unban', 'user.role', 'user.suspend', 'user.reset_password', 'flag.uphold', 'flag.dismiss',
      'message.delete', 'message.hide', 'view_conversation', 'settings.update', 'broadcast']) {
      expect(actions.has(a), a).toBe(true);
    }

    const keyEntry = (await auditEntries()).find((e) => e.action === 'settings.update' && e.details.changed?.includes('openrouter_api_key'));
    expect(keyEntry).toBeDefined();
    expect(keyEntry.details).toEqual({ changed: ['openrouter_api_key'] });

    const rawRows = db.prepare('SELECT details FROM audit_log').all().map((r) => r.details).join('\n');
    expect(rawRows).not.toContain(KEY);
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });
});

describe('account deletion by admin', () => {
  it('deletes a user, promotes group owners, drops empty conversations', async () => {
    const groupFG = await frank.agent.post('/api/conversations').send({ type: 'group', name: 'Frank group', memberIds: [bob.user.id] });
    expect(groupFG.status).toBe(201);
    const gid = groupFG.body.conversation.id;

    const soloG = await frank.agent.post('/api/conversations').send({ type: 'group', name: 'Solo group', memberIds: [grace.user.id] });
    const sid = soloG.body.conversation.id;
    expect((await grace.agent.delete(`/api/conversations/${sid}/members/${grace.user.id}`)).status).toBe(204);

    const res = await admin.agent.delete(`/api/admin/users/${frank.user.id}`);
    expect(res.status).toBe(204);

    expect((await admin.agent.get(`/api/admin/users/${frank.user.id}`)).status).toBe(404);
    expect((await frank.agent.get('/api/auth/me')).status).toBe(401);

    const group = await bob.agent.get(`/api/conversations/${gid}`);
    expect(group.status).toBe(200);
    expect(group.body.conversation.members.map((m) => m.id)).not.toContain(frank.user.id);
    expect(group.body.conversation.members.find((m) => m.id === bob.user.id).role).toBe('owner');

    expect(db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(sid)).toBeUndefined();
    expect((await auditEntries()).some((e) => e.action === 'user.delete' && e.targetId === frank.user.id)).toBe(true);
  });

  it('404s when deleting an unknown user', async () => {
    expect((await admin.agent.delete('/api/admin/users/999999')).status).toBe(404);
  });
});
