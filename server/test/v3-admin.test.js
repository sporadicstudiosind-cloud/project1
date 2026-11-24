import http from 'node:http';
import request from 'supertest';
import { Server } from 'socket.io';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createApp, makeUser, createDM, connectSocket, waitForEvent, expectNoEvent, PASSWORD, uniq } from './helpers.js';
import { db, now } from '../src/db.js';
import { attachSocket } from '../src/socket.js';
import { csvCell } from '../src/routes/admin.js';

const app = createApp();

let admin;
let bob;
let carol;
let dave;
let ann;
let ben;
let cat;

const DAY = 24 * 60 * 60 * 1000;
const startOfTodayUtc = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};
const settingsNow = async (patch) => admin.agent.patch('/api/admin/settings').send(patch);
const auditEntries = async (query = {}) => (await admin.agent.get('/api/admin/audit').query({ page: 1, ...query })).body.entries;

function insertFlag({ messageId = null, userId, conversationId = null, severity = 'medium', source = 'ai', status = 'open', reporterId = null, body = 'flagged body' }) {
  return Number(db.prepare(`INSERT INTO moderation_flags
    (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, status, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    messageId, userId, conversationId, body, JSON.stringify(['harassment']), severity, 'test reason', source, reporterId, status, Date.now(),
  ).lastInsertRowid);
}
const hideRow = (messageId) => db.prepare("UPDATE messages SET hidden_at = ?, moderation_status = 'flagged' WHERE id = ?").run(Date.now(), messageId);
const hiddenAt = (messageId) => db.prepare('SELECT hidden_at FROM messages WHERE id = ?').get(messageId).hidden_at;
const userStrikes = async (u) => (await admin.agent.get(`/api/admin/users/${u.user.id}`)).body.user.strikes;

beforeAll(async () => {
  admin = await makeUser(app, { prefix: 'adm', displayName: 'Site Admin' });
  bob = await makeUser(app, { prefix: 'bob' });
  carol = await makeUser(app, { prefix: 'carol' });
  dave = await makeUser(app, { prefix: 'dave' });
  ann = await makeUser(app, { prefix: 'ann' });
  ben = await makeUser(app, { prefix: 'ben' });
  cat = await makeUser(app, { prefix: 'cat' });
});

describe('authorization for v3 admin routes', () => {
  const routes = [
    ['get', '/api/admin/stats/activity'],
    ['get', '/api/admin/moderation/stats'],
    ['post', '/api/admin/flags/bulk-review'],
    ['post', '/api/admin/users/bulk'],
    ['post', '/api/admin/users/1/logout-all'],
    ['get', '/api/admin/users/1/notes'],
    ['post', '/api/admin/users/1/notes'],
    ['delete', '/api/admin/notes/1'],
    ['post', '/api/admin/blocklist/test'],
    ['get', '/api/admin/invites'],
    ['post', '/api/admin/invites'],
    ['delete', '/api/admin/invites/abcdefghij'],
  ];
  it.each(routes)('%s %s is 403 for a non-admin and 401 when logged out', async (method, path) => {
    expect((await bob.agent[method](path).send({})).status).toBe(403);
    expect((await request(app)[method](path).send({})).status).toBe(401);
  });
});

describe('self-protection', () => {
  it('an admin cannot suspend, ban, demote, delete, log out or bulk-act on themselves', async () => {
    const until = Date.now() + 3600e3;
    expect((await admin.agent.patch(`/api/admin/users/${admin.user.id}`).send({ suspendedUntil: until })).status).toBe(400);
    expect((await admin.agent.patch(`/api/admin/users/${admin.user.id}`).send({ banned: true })).status).toBe(400);
    expect((await admin.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'user' })).status).toBe(400);
    expect((await admin.agent.delete(`/api/admin/users/${admin.user.id}`)).status).toBe(400);
    expect((await admin.agent.post(`/api/admin/users/${admin.user.id}/logout-all`)).status).toBe(400);
    for (const action of ['ban', 'unban', 'suspend', 'unsuspend', 'logout']) {
      const res = await admin.agent.post('/api/admin/users/bulk').send({ ids: [admin.user.id], action });
      expect(res.status, action).toBe(400);
    }
    // A mixed bulk request is refused as a whole: bob is untouched.
    const mixed = await admin.agent.post('/api/admin/users/bulk').send({ ids: [admin.user.id, bob.user.id], action: 'ban' });
    expect(mixed.status).toBe(400);
    expect((await admin.agent.get(`/api/admin/users/${bob.user.id}`)).body.user.bannedAt).toBeNull();

    const me = (await admin.agent.get(`/api/admin/users/${admin.user.id}`)).body.user;
    expect(me.suspendedUntil).toBeNull();
    expect(me.bannedAt).toBeNull();
    expect(me.role).toBe('owner');
  });

  it('an admin may lift their own suspension value (null), which is a no-op here', async () => {
    const res = await admin.agent.patch(`/api/admin/users/${admin.user.id}`).send({ suspendedUntil: null });
    expect(res.status).toBe(200);
  });
});

describe('settings: defaults and validation', () => {
  it('exposes the v3 settings with their defaults', async () => {
    const res = await admin.agent.get('/api/admin/settings');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      blocklist: [],
      registration_mode: 'open',
      registration_open: true,
      maintenance_mode: false,
      maintenance_message: '',
      app_name: 'SillyChat',
      accent_color: '',
      welcome_message: '',
      announcement_starts_at: null,
      announcement_ends_at: null,
    });
  });

  it('rejects invalid branding, maintenance and announcement values', async () => {
    const bad = [
      { app_name: '' },
      { app_name: 'x'.repeat(41) },
      { accent_color: 'red' },
      { accent_color: '#12345' },
      { welcome_message: 'x'.repeat(501) },
      { maintenance_message: 'x'.repeat(301) },
      { maintenance_mode: 'yes' },
      { registration_mode: 'public' },
      { announcement_starts_at: -1 },
      { announcement_starts_at: 2000, announcement_ends_at: 1000 },
    ];
    for (const body of bad) {
      expect((await settingsNow(body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('accepts valid branding and accent values', async () => {
    const res = await settingsNow({ app_name: 'Acme Chat', accent_color: '#FF8800', welcome_message: 'Welcome aboard!' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ app_name: 'Acme Chat', accent_color: '#FF8800', welcome_message: 'Welcome aboard!' });
    const meta = (await request(app).get('/api/meta')).body;
    expect(meta).toMatchObject({ appName: 'Acme Chat', accentColor: '#FF8800', welcomeMessage: 'Welcome aboard!' });
    await settingsNow({ app_name: 'SillyChat', accent_color: '', welcome_message: '' });
  });
});

describe('blocklist', () => {
  it('stores valid entries, generating ids when missing', async () => {
    const res = await settingsNow({
      blocklist: [
        { pattern: 'darn', action: 'flag', severity: 'low' },
        { id: 'custom-1', pattern: 'bad\\w+', isRegex: true, action: 'block', severity: 'high' },
      ],
    });
    expect(res.status).toBe(200);
    const list = res.body.blocklist;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ pattern: 'darn', isRegex: false, action: 'flag', severity: 'low' });
    expect(list[0].id).toMatch(/^bl_[0-9a-f]{12}$/);
    expect(list[1]).toMatchObject({ id: 'custom-1', isRegex: true, action: 'block', severity: 'high' });
    expect((await admin.agent.get('/api/admin/settings')).body.blocklist).toEqual(list);
  });

  it('rejects invalid entries with 400', async () => {
    const bad = [
      [{ pattern: '(', isRegex: true, action: 'flag' }],                    // does not compile
      [{ pattern: '(a+)+', isRegex: true, action: 'flag' }],                // nested quantifiers
      [{ pattern: 'a'.repeat(201), action: 'flag' }],                       // too long
      [{ pattern: '', action: 'flag' }],                                    // empty
      [{ pattern: 'x', action: 'warn' }],                                   // bad action
      [{ pattern: 'x', action: 'flag', severity: 'extreme' }],              // bad severity
      [{ pattern: 'a*', isRegex: true, action: 'flag' }],                   // matches the empty string
      [{ id: 'same', pattern: 'x', action: 'flag' }, { id: 'same', pattern: 'y', action: 'flag' }], // duplicate id
      Array.from({ length: 201 }, (_, i) => ({ pattern: `word${i}`, action: 'flag' })), // over 200 entries
    ];
    for (const blocklist of bad) {
      const res = await settingsNow({ blocklist });
      expect(res.status, JSON.stringify(blocklist).slice(0, 80)).toBe(400);
    }
  });

  it('POST /blocklist/test reports matches with word boundaries and writes nothing', async () => {
    await settingsNow({
      blocklist: [
        { pattern: 'darn', action: 'flag', severity: 'low' },
        { pattern: 'bad\\w+', isRegex: true, action: 'block', severity: 'high' },
      ],
    });
    const hit = await admin.agent.post('/api/admin/blocklist/test').send({ text: 'well, DARN it' });
    expect(hit.status).toBe(200);
    expect(hit.body.matches).toEqual([expect.objectContaining({ pattern: 'darn', action: 'flag', severity: 'low' })]);

    const partial = await admin.agent.post('/api/admin/blocklist/test').send({ text: 'darnel and darnit' });
    expect(partial.body.matches).toEqual([]);

    const regex = await admin.agent.post('/api/admin/blocklist/test').send({ text: 'a badger' });
    expect(regex.body.matches).toEqual([expect.objectContaining({ action: 'block', severity: 'high' })]);

    expect((await admin.agent.post('/api/admin/blocklist/test').send({})).status).toBe(400);
    await settingsNow({ blocklist: [] });
  });
});

describe('registration mode and invites', () => {
  let inviteCode;
  let inviteId;

  it('creates an invite with a 10 character url-safe code', async () => {
    const res = await admin.agent.post('/api/admin/invites').send({ maxUses: 2, note: 'friends' });
    expect(res.status).toBe(201);
    expect(res.body.invite).toMatchObject({ maxUses: 2, uses: 0, note: 'friends', active: true, expiresAt: null });
    expect(res.body.invite.code).toMatch(/^[A-Za-z0-9_-]{10}$/);
    inviteCode = res.body.invite.code;
    inviteId = inviteCode;
    expect((await admin.agent.get('/api/admin/invites')).body.invites.map((i) => i.code)).toContain(inviteCode);
  });

  it('invite mode: registration needs a valid code and each use is counted', async () => {
    expect((await settingsNow({ registration_mode: 'invite' })).body).toMatchObject({ registration_mode: 'invite', registration_open: true });
    expect((await request(app).get('/api/meta')).body).toMatchObject({ registrationMode: 'invite', registrationOpen: true });

    const noCode = await request(app).post('/api/auth/register').send({ username: uniq('nocode'), password: PASSWORD });
    expect(noCode.status).toBe(403);
    expect(noCode.body.error).toBe('Invalid or expired invite code');

    const wrong = await request(app).post('/api/auth/register').send({ username: uniq('wrong'), password: PASSWORD, inviteCode: 'AAAAAAAAAA' });
    expect(wrong.status).toBe(403);

    const first = await request(app).post('/api/auth/register').send({ username: uniq('joiner'), password: PASSWORD, inviteCode });
    expect(first.status).toBe(201);
    expect(first.body.user.role).toBe('user');
    const second = await request(app).post('/api/auth/register').send({ username: uniq('joiner'), password: PASSWORD, inviteCode });
    expect(second.status).toBe(201);

    const third = await request(app).post('/api/auth/register').send({ username: uniq('late'), password: PASSWORD, inviteCode });
    expect(third.status).toBe(403);
    const listed = (await admin.agent.get('/api/admin/invites')).body.invites.find((i) => i.code === inviteCode);
    expect(listed).toMatchObject({ uses: 2, maxUses: 2, active: false });
  });

  it('a failed signup does not spend an invite use', async () => {
    const res = await admin.agent.post('/api/admin/invites').send({ maxUses: 1 });
    const code = res.body.invite.code;
    const taken = await request(app).post('/api/auth/register').send({ username: bob.user.username, password: PASSWORD, inviteCode: code });
    expect(taken.status).toBe(409);
    const ok = await request(app).post('/api/auth/register').send({ username: uniq('fine'), password: PASSWORD, inviteCode: code });
    expect(ok.status).toBe(201);
    await admin.agent.delete(`/api/admin/invites/${code}`);
  });

  it('expired invites are refused and not counted', async () => {
    const res = await admin.agent.post('/api/admin/invites').send({ expiresInHours: 1 });
    const code = res.body.invite.code;
    expect(res.body.invite.expiresAt).toBeGreaterThan(Date.now());
    db.prepare('UPDATE invites SET expires_at = ? WHERE code = ?').run(Date.now() - 1000, code);
    const expired = await request(app).post('/api/auth/register').send({ username: uniq('stale'), password: PASSWORD, inviteCode: code });
    expect(expired.status).toBe(403);
    expect(db.prepare('SELECT uses FROM invites WHERE code = ?').get(code).uses).toBe(0);
    expect((await admin.agent.get('/api/admin/invites')).body.invites.find((i) => i.code === code).active).toBe(false);
  });

  it('deletes an invite, after which its code no longer works', async () => {
    expect((await admin.agent.delete(`/api/admin/invites/${inviteId}`)).status).toBe(204);
    expect((await admin.agent.delete(`/api/admin/invites/${inviteId}`)).status).toBe(404);
    expect((await admin.agent.get('/api/admin/invites')).body.invites.map((i) => i.code)).not.toContain(inviteId);
    const res = await request(app).post('/api/auth/register').send({ username: uniq('gone'), password: PASSWORD, inviteCode: inviteId });
    expect(res.status).toBe(403);
  });

  it('closed mode refuses registration even with a code, and keeps registration_open in sync', async () => {
    const code = (await admin.agent.post('/api/admin/invites').send({})).body.invite.code;
    expect((await settingsNow({ registration_mode: 'closed' })).body).toMatchObject({ registration_mode: 'closed', registration_open: false });
    expect((await request(app).get('/api/meta')).body).toMatchObject({ registrationMode: 'closed', registrationOpen: false });
    const res = await request(app).post('/api/auth/register').send({ username: uniq('shut'), password: PASSWORD, inviteCode: code });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Registration is currently closed');

    // The legacy switch maps onto the same state.
    expect((await settingsNow({ registration_open: true })).body.registration_mode).toBe('open');
    expect((await settingsNow({ registration_open: false })).body.registration_mode).toBe('closed');
    await settingsNow({ registration_mode: 'open' });
    expect((await request(app).get('/api/meta')).body.registrationMode).toBe('open');
  });
});

describe('first account in a fresh database', () => {
  it('needs no invite code even in invite mode', async () => {
    vi.resetModules();
    const fresh = await import('../src/app.js');
    const settings = await import('../src/settings.js');
    const freshApp = fresh.createApp();
    settings.setSetting('registration_mode', 'invite');

    const first = await request(freshApp).post('/api/auth/register').send({ username: uniq('root'), password: PASSWORD });
    expect(first.status).toBe(201);
    expect(first.body.user.role).toBe('owner');

    const second = await request(freshApp).post('/api/auth/register').send({ username: uniq('next'), password: PASSWORD });
    expect(second.status).toBe(403);
  });
});

describe('user notes and warnings', () => {
  let noteId;

  it('adds, lists and deletes notes; the user detail includes them', async () => {
    const res = await admin.agent.post(`/api/admin/users/${bob.user.id}/notes`).send({ body: 'Prefers DMs' });
    expect(res.status).toBe(201);
    expect(res.body.note).toMatchObject({ kind: 'note', body: 'Prefers DMs', userId: bob.user.id, admin: { id: admin.user.id, displayName: 'Site Admin' } });
    noteId = res.body.note.id;

    const list = await admin.agent.get(`/api/admin/users/${bob.user.id}/notes`);
    expect(list.body.notes.map((n) => n.id)).toContain(noteId);
    const detail = await admin.agent.get(`/api/admin/users/${bob.user.id}`);
    expect(detail.body.notes.map((n) => n.id)).toContain(noteId);

    expect((await admin.agent.delete(`/api/admin/notes/${noteId}`)).status).toBe(204);
    expect((await admin.agent.delete(`/api/admin/notes/${noteId}`)).status).toBe(404);
    expect((await admin.agent.get(`/api/admin/users/${bob.user.id}/notes`)).body.notes.map((n) => n.id)).not.toContain(noteId);
  });

  it('validates the body and kind, and 404s for an unknown user', async () => {
    expect((await admin.agent.post(`/api/admin/users/${bob.user.id}/notes`).send({ body: '' })).status).toBe(400);
    expect((await admin.agent.post(`/api/admin/users/${bob.user.id}/notes`).send({ body: 'x'.repeat(2001) })).status).toBe(400);
    expect((await admin.agent.post(`/api/admin/users/${bob.user.id}/notes`).send({ body: 'ok', kind: 'shout' })).status).toBe(400);
    expect((await admin.agent.post('/api/admin/users/999999/notes').send({ body: 'ok' })).status).toBe(404);
  });

  it('a warning is pushed to the user over the socket; a plain note is not', async () => {
    const io = new Server();
    const wsApp = createApp({ io });
    const wsServer = http.createServer(wsApp);
    io.attach(wsServer);
    attachSocket(io);
    await new Promise((resolve) => wsServer.listen(0, resolve));
    const url = `http://localhost:${wsServer.address().port}`;
    const socket = await connectSocket(url, { auth: { token: ann.token } });
    try {
      const got = waitForEvent(socket, 'account:warning', { timeout: 4000 });
      const warn = await request(wsApp).post(`/api/admin/users/${ann.user.id}/notes`)
        .set('Authorization', `Bearer ${admin.token}`).send({ body: 'Please keep it civil', kind: 'warning' });
      expect(warn.status).toBe(201);
      const payload = await got;
      expect(payload).toEqual({ body: 'Please keep it civil', at: expect.any(Number) });

      const quiet = expectNoEvent(socket, 'account:warning', 400);
      await request(wsApp).post(`/api/admin/users/${ann.user.id}/notes`)
        .set('Authorization', `Bearer ${admin.token}`).send({ body: 'just a note' });
      await quiet;
    } finally {
      socket.close();
      await new Promise((resolve) => wsServer.close(resolve));
    }
  });
});

describe('bulk users and logout-all', () => {
  it('bans, unbans, suspends, unsuspends and logs out several users at once', async () => {
    const ban = await admin.agent.post('/api/admin/users/bulk').send({ ids: [ben.user.id, cat.user.id], action: 'ban', reason: 'spam wave' });
    expect(ban.status).toBe(200);
    expect(ban.body.users.map((u) => u.id)).toEqual([ben.user.id, cat.user.id]);
    expect(ban.body.users.every((u) => u.bannedAt && u.banReason === 'spam wave')).toBe(true);
    expect((await request(app).post('/api/auth/login').send({ username: ben.user.username, password: PASSWORD })).status).toBe(403);

    const unban = await admin.agent.post('/api/admin/users/bulk').send({ ids: [ben.user.id, cat.user.id], action: 'unban' });
    expect(unban.body.users.every((u) => u.bannedAt === null)).toBe(true);

    const before = Date.now();
    const suspend = await admin.agent.post('/api/admin/users/bulk').send({ ids: [ben.user.id, cat.user.id], action: 'suspend', hours: 2, reason: 'cooling off' });
    for (const u of suspend.body.users) {
      expect(u.suspendedUntil).toBeGreaterThanOrEqual(before + 2 * 3600e3 - 1000);
      expect(u.suspendedUntil).toBeLessThanOrEqual(Date.now() + 2 * 3600e3 + 1000);
    }
    const unsuspend = await admin.agent.post('/api/admin/users/bulk').send({ ids: [ben.user.id, cat.user.id], action: 'unsuspend' });
    expect(unsuspend.body.users.every((u) => u.suspendedUntil === null)).toBe(true);

    // A ban revokes sessions (token_version), so ben signs in again before the logout step.
    const benAgent = request.agent(app);
    expect((await benAgent.post('/api/auth/login').send({ username: ben.user.username, password: PASSWORD })).status).toBe(200);
    ben.agent = benAgent;
    expect((await benAgent.get('/api/auth/me')).status).toBe(200);
    const out = await admin.agent.post('/api/admin/users/bulk').send({ ids: [ben.user.id], action: 'logout' });
    expect(out.status).toBe(200);
    expect((await benAgent.get('/api/auth/me')).status).toBe(401);
  });

  it('validates bulk requests and 404s on unknown ids without changing anyone', async () => {
    expect((await admin.agent.post('/api/admin/users/bulk').send({ ids: [], action: 'ban' })).status).toBe(400);
    expect((await admin.agent.post('/api/admin/users/bulk').send({ ids: Array.from({ length: 101 }, (_, i) => i + 1), action: 'ban' })).status).toBe(400);
    expect((await admin.agent.post('/api/admin/users/bulk').send({ ids: [1], action: 'delete' })).status).toBe(400);
    const missing = await admin.agent.post('/api/admin/users/bulk').send({ ids: [dave.user.id, 999999], action: 'ban' });
    expect(missing.status).toBe(404);
    expect((await admin.agent.get(`/api/admin/users/${dave.user.id}`)).body.user.bannedAt).toBeNull();
  });

  it('logout-all revokes every session of a user', async () => {
    const dAgent = dave.agent;
    expect((await dAgent.get('/api/auth/me')).status).toBe(200);
    expect((await admin.agent.post(`/api/admin/users/${dave.user.id}/logout-all`)).status).toBe(204);
    expect((await dAgent.get('/api/auth/me')).status).toBe(401);
    const daveAgent = request.agent(app);
    expect((await daveAgent.post('/api/auth/login').send({ username: dave.user.username, password: PASSWORD })).status).toBe(200);
    dave.agent = daveAgent; // later tests use the new session
    expect((await admin.agent.post('/api/admin/users/999999/logout-all')).status).toBe(404);
    expect((await auditEntries({ action: 'user.logout_all' })).some((e) => e.target.id === dave.user.id)).toBe(true);
  });
});

describe('activity and moderation stats', () => {
  it('activity: 14 UTC day buckets by default, with message, signup, flag and active-sender counts', async () => {
    const res = await admin.agent.get('/api/admin/stats/activity');
    expect(res.status).toBe(200);
    const days = res.body.days;
    expect(days).toHaveLength(14);
    const todayKey = new Date().toISOString().slice(0, 10);
    expect(days.at(-1).date).toBe(todayKey);
    expect(days[0].date).toBe(new Date(startOfTodayUtc() - 13 * DAY).toISOString().slice(0, 10));
    for (const d of days) expect(d).toMatchObject({ messages: expect.any(Number), signups: expect.any(Number), flags: expect.any(Number), activeUsers: expect.any(Number) });

    const windowStart = startOfTodayUtc() - 13 * DAY;
    const signupsInDb = db.prepare('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?').get(windowStart).n;
    expect(days.reduce((s, d) => s + d.signups, 0)).toBe(signupsInDb);
    const activeInDb = db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM messages WHERE created_at >= ?').get(startOfTodayUtc()).n;
    expect(days.at(-1).activeUsers).toBe(activeInDb);
  });

  it('activity: counts new messages in today\'s bucket', async () => {
    const dm = await createDM(carol, dave);
    const before = (await admin.agent.get('/api/admin/stats/activity').query({ days: 2 })).body.days.at(-1);
    expect(before.date).toBe(new Date().toISOString().slice(0, 10));
    expect((await carol.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'one' })).status).toBe(201);
    expect((await dave.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'two' })).status).toBe(201);
    const after = (await admin.agent.get('/api/admin/stats/activity').query({ days: 2 })).body.days;
    expect(after).toHaveLength(2);
    expect(after.at(-1).messages - before.messages).toBe(2);
    expect(after.at(-1).activeUsers).toBeGreaterThanOrEqual(2);
  });

  it('activity: rejects out-of-range days', async () => {
    expect((await admin.agent.get('/api/admin/stats/activity').query({ days: 0 })).status).toBe(400);
    expect((await admin.agent.get('/api/admin/stats/activity').query({ days: 91 })).status).toBe(400);
  });

  it('moderation stats: categories, sources, severities and outcomes over the window', async () => {
    const before = (await admin.agent.get('/api/admin/moderation/stats').query({ days: 30 })).body;
    insertFlag({ userId: bob.user.id, severity: 'medium', source: 'ai', status: 'open' });
    insertFlag({ userId: bob.user.id, severity: 'high', source: 'report', status: 'upheld', reporterId: carol.user.id });
    insertFlag({ userId: bob.user.id, severity: 'low', source: 'admin', status: 'dismissed' });
    const res = await admin.agent.get('/api/admin/moderation/stats').query({ days: 30 });
    expect(res.status).toBe(200);
    const after = res.body;
    expect(after.byCategory.harassment - (before.byCategory.harassment ?? 0)).toBe(3);
    expect(after.bySource).toMatchObject({ ai: before.bySource.ai + 1, report: before.bySource.report + 1, admin: before.bySource.admin + 1 });
    expect(after.bySeverity).toMatchObject({ low: before.bySeverity.low + 1, medium: before.bySeverity.medium + 1, high: before.bySeverity.high + 1 });
    expect(after.upheld - before.upheld).toBe(1);
    expect(after.dismissed - before.dismissed).toBe(1);
    expect(after.open - before.open).toBe(1);
    const decided = after.upheld + after.dismissed;
    expect(after.dismissRate).toBe(Math.round((after.dismissed / decided) * 1000) / 1000);
    expect((await admin.agent.get('/api/admin/moderation/stats').query({ days: 366 })).status).toBe(400);
  });
});

describe('flag list filters', () => {
  it('filters by source, severity and category server-side so total is correct', async () => {
    const uid = bob.user.id;
    const marker = uniq('flt');
    const f1 = insertFlag({ userId: uid, severity: 'high', source: 'report', status: 'open', reporterId: carol.user.id, body: marker });
    db.prepare("UPDATE moderation_flags SET categories = ? WHERE id = ?").run(JSON.stringify(['spam', 'hate']), f1);
    const f2 = insertFlag({ userId: uid, severity: 'low', source: 'ai', status: 'open', body: marker });
    db.prepare("UPDATE moderation_flags SET categories = ? WHERE id = ?").run(JSON.stringify(['spamming']), f2);

    const bySource = await admin.agent.get('/api/admin/flags').query({ status: 'open', source: 'report' });
    expect(bySource.body.flags.every((f) => f.source === 'report')).toBe(true);
    expect(bySource.body.total).toBe(db.prepare("SELECT COUNT(*) AS n FROM moderation_flags WHERE status = 'open' AND source = 'report'").get().n);

    const bySev = await admin.agent.get('/api/admin/flags').query({ status: 'all', severity: 'high' });
    expect(bySev.body.flags.every((f) => f.severity === 'high')).toBe(true);
    expect(bySev.body.total).toBe(db.prepare("SELECT COUNT(*) AS n FROM moderation_flags WHERE severity = 'high'").get().n);

    // Exact element match: 'spam' matches f1 but not 'spamming'.
    const byCat = await admin.agent.get('/api/admin/flags').query({ status: 'all', category: 'spam' });
    expect(byCat.body.flags.map((f) => f.id)).toContain(f1);
    expect(byCat.body.flags.map((f) => f.id)).not.toContain(f2);
    expect(byCat.body.total).toBe(db.prepare(`SELECT COUNT(*) AS n FROM moderation_flags f
      WHERE EXISTS (SELECT 1 FROM json_each(f.categories) j WHERE j.value = 'spam')`).get().n);

    const combined = await admin.agent.get('/api/admin/flags').query({ status: 'all', source: 'ai', severity: 'low' });
    expect(combined.body.flags.map((f) => f.id)).toContain(f2);
    expect(combined.body.flags.every((f) => f.source === 'ai' && f.severity === 'low')).toBe(true);
    expect((await admin.agent.get('/api/admin/flags').query({ source: 'bogus' })).status).toBe(400);
    expect((await admin.agent.get('/api/admin/flags').query({ severity: 'extreme' })).status).toBe(400);
  });
});

describe('flag reopen and bulk review', () => {
  let conv;
  let msgs;

  beforeAll(async () => {
    conv = await createDM(carol, bob);
    const post = async (body) => (await carol.agent.post(`/api/conversations/${conv.id}/messages`).send({ body })).body.message.id;
    msgs = { ai: await post('ai target'), low: await post('low target'), rep: await post('report target'), a: await post('bulk a'), b: await post('bulk b') };
  });

  it('reopen an AI flag: it is re-hidden when it hides on its own', async () => {
    const flagId = insertFlag({ messageId: msgs.ai, userId: carol.user.id, conversationId: conv.id, severity: 'medium', source: 'ai' });
    hideRow(msgs.ai);
    expect((await admin.agent.post(`/api/admin/flags/${flagId}/review`).send({ action: 'dismiss' })).body.messageHidden).toBe(false);
    expect(hiddenAt(msgs.ai)).toBeNull();

    const reopened = await admin.agent.post(`/api/admin/flags/${flagId}/review`).send({ action: 'reopen' });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ status: 'open', reviewedBy: null, reviewedAt: null, messageHidden: true });
    expect(hiddenAt(msgs.ai)).not.toBeNull();
    expect((await auditEntries({ action: 'flag.reopen' })).some((e) => e.target.id === flagId)).toBe(true);
  });

  it('reopen a low-severity AI flag: the message stays visible', async () => {
    const flagId = insertFlag({ messageId: msgs.low, userId: carol.user.id, conversationId: conv.id, severity: 'low', source: 'ai', status: 'dismissed' });
    const res = await admin.agent.post(`/api/admin/flags/${flagId}/review`).send({ action: 'reopen' });
    expect(res.body).toMatchObject({ status: 'open', messageHidden: false });
    expect(hiddenAt(msgs.low)).toBeNull();
  });

  it('reopen an upheld user report: the message is un-hidden and strikes are recounted', async () => {
    const before = await userStrikes(carol);
    const flagId = insertFlag({ messageId: msgs.rep, userId: carol.user.id, conversationId: conv.id, severity: 'medium', source: 'report', reporterId: bob.user.id });
    await admin.agent.post(`/api/admin/flags/${flagId}/review`).send({ action: 'uphold' });
    expect(hiddenAt(msgs.rep)).not.toBeNull();
    expect(await userStrikes(carol)).toBe(before + 1);

    const reopened = await admin.agent.post(`/api/admin/flags/${flagId}/review`).send({ action: 'reopen' });
    expect(reopened.body).toMatchObject({ status: 'open', messageHidden: false });
    expect(hiddenAt(msgs.rep)).toBeNull();
    expect(await userStrikes(carol)).toBe(before);
  });

  it('bulk uphold and dismiss act on many flags; a missing id changes nothing', async () => {
    const f1 = insertFlag({ messageId: msgs.a, userId: carol.user.id, conversationId: conv.id, severity: 'medium', source: 'ai' });
    const f2 = insertFlag({ messageId: msgs.b, userId: carol.user.id, conversationId: conv.id, severity: 'medium', source: 'ai' });
    hideRow(msgs.a);
    hideRow(msgs.b);

    const atomic = await admin.agent.post('/api/admin/flags/bulk-review').send({ ids: [f1, 999999], action: 'dismiss' });
    expect(atomic.status).toBe(404);
    expect(db.prepare('SELECT status FROM moderation_flags WHERE id = ?').get(f1).status).toBe('open');

    const up = await admin.agent.post('/api/admin/flags/bulk-review').send({ ids: [f1, f2], action: 'uphold' });
    expect(up.status).toBe(200);
    expect(up.body.flags.map((f) => f.status)).toEqual(['upheld', 'upheld']);
    expect(hiddenAt(msgs.a)).not.toBeNull();

    const down = await admin.agent.post('/api/admin/flags/bulk-review').send({ ids: [f1, f2], action: 'dismiss' });
    expect(down.body.flags.map((f) => f.status)).toEqual(['dismissed', 'dismissed']);
    expect(hiddenAt(msgs.a)).toBeNull();
    expect(hiddenAt(msgs.b)).toBeNull();
  });

  it('bulk review validates ids and action', async () => {
    expect((await admin.agent.post('/api/admin/flags/bulk-review').send({ ids: [], action: 'uphold' })).status).toBe(400);
    expect((await admin.agent.post('/api/admin/flags/bulk-review').send({ ids: [1], action: 'reopen' })).status).toBe(400);
    expect((await admin.agent.post('/api/admin/flags/bulk-review').send({ ids: Array.from({ length: 101 }, (_, i) => i + 1), action: 'uphold' })).status).toBe(400);
  });
});

describe('announcement window and meta', () => {
  it('/api/meta returns the announcement only inside its schedule window', async () => {
    const t = Date.now();
    await settingsNow({ announcement: 'Launch party', announcement_starts_at: t + 3600e3, announcement_ends_at: null });
    expect((await request(app).get('/api/meta')).body.announcement).toBe('');

    await settingsNow({ announcement_starts_at: t - 3600e3, announcement_ends_at: t + 3600e3 });
    expect((await request(app).get('/api/meta')).body.announcement).toBe('Launch party');

    await settingsNow({ announcement_starts_at: t - 7200e3, announcement_ends_at: t - 60e3 });
    expect((await request(app).get('/api/meta')).body.announcement).toBe('');

    await settingsNow({ announcement_starts_at: null, announcement_ends_at: null });
    expect((await request(app).get('/api/meta')).body.announcement).toBe('Launch party');
    await settingsNow({ announcement: '' });
  });

  it('/api/meta exposes branding, maintenance state and registration mode', async () => {
    const meta = (await request(app).get('/api/meta')).body;
    expect(meta).toMatchObject({
      appName: 'SillyChat',
      accentColor: '',
      welcomeMessage: '',
      maintenance: { on: false, message: '' },
      registrationMode: 'open',
      registrationOpen: true,
    });
  });
});

describe('maintenance mode', () => {
  it('blocks non-admin API requests with 503 and keeps auth, meta, health and admin working', async () => {
    expect((await settingsNow({ maintenance_mode: true, maintenance_message: 'Back at 5pm' })).status).toBe(200);
    try {
      const blocked = await carol.agent.get('/api/conversations');
      expect(blocked.status).toBe(503);
      expect(blocked.body).toEqual({ error: 'Back at 5pm', maintenance: true });

      const write = await carol.agent.post('/api/users/me/status').send({});
      expect(write.status).toBe(503);

      expect((await carol.agent.get('/api/auth/me')).status).toBe(200);
      expect((await request(app).post('/api/auth/login').send({ username: carol.user.username, password: PASSWORD })).status).toBe(200);
      expect((await request(app).get('/api/meta')).body.maintenance).toEqual({ on: true, message: 'Back at 5pm' });
      expect((await request(app).get('/api/health')).status).toBe(200);

      expect((await admin.agent.get('/api/conversations')).status).toBe(200);
      expect((await admin.agent.get('/api/admin/stats')).status).toBe(200);

      // Logged out requests are not turned into 503s; the route answers 401.
      expect((await request(app).get('/api/conversations')).status).toBe(401);
    } finally {
      await settingsNow({ maintenance_mode: false });
    }
    expect((await carol.agent.get('/api/conversations')).status).toBe(200);
  });

  it('falls back to a default maintenance message when none is set', async () => {
    await settingsNow({ maintenance_mode: true, maintenance_message: '' });
    try {
      const res = await bob.agent.get('/api/conversations');
      expect(res.status).toBe(503);
      expect(res.body.maintenance).toBe(true);
      expect(res.body.error).toMatch(/maintenance/i);
    } finally {
      await settingsNow({ maintenance_mode: false });
    }
  });
});

describe('audit log filters, labels and CSV', () => {
  it('filters by action and admin, and rejects a bad date', async () => {
    const actions = await auditEntries({ action: 'settings.update' });
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((e) => e.action === 'settings.update')).toBe(true);

    const byAdmin = await auditEntries({ adminId: admin.user.id });
    expect(byAdmin.every((e) => e.admin?.id === admin.user.id)).toBe(true);
    expect((await admin.agent.get('/api/admin/audit').query({ to: 'not a date' })).status).toBe(400);
  });

  it('filters by time range (from inclusive, to exclusive)', async () => {
    const from = Date.now() - 60e3;
    await admin.agent.post(`/api/admin/users/${cat.user.id}/notes`).send({ body: 'range check' });
    const recent = await auditEntries({ from: String(from) });
    expect(recent.some((e) => e.action === 'user.note')).toBe(true);
    expect(recent.every((e) => e.createdAt >= from)).toBe(true);
    const older = await auditEntries({ to: String(from) });
    expect(older.every((e) => e.createdAt <= from)).toBe(true);
    const window = await auditEntries({ from: String(from), to: String(Date.now() + 60e3) });
    expect(window.some((e) => e.action === 'user.note')).toBe(true);
  });

  it('entries carry the admin and a resolved target label', async () => {
    const [ban] = await auditEntries({ action: 'user.logout_all' });
    expect(ban.admin).toEqual({ id: admin.user.id, displayName: 'Site Admin' });
    expect(ban.target).toEqual({ type: 'user', id: expect.any(Number), label: expect.any(String) });
    const note = (await auditEntries({ action: 'user.note' })).find((e) => e.target.id === cat.user.id);
    expect(note.target.label).toBe(cat.user.username);
  });

  it('CSV export has a download header and a header row', async () => {
    const res = await admin.agent.get('/api/admin/audit').query({ format: 'csv' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="?audit-\d{4}-\d{2}-\d{2}\.csv"?$/);
    const lines = res.text.split('\r\n');
    expect(lines[0]).toBe('id,createdAt,adminId,adminName,action,targetType,targetId,targetLabel,details');
    expect(lines.length).toBeGreaterThan(2);
  });

  it('CSV cells are escaped per RFC 4180 and guarded against formula injection', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell(null)).toBe('');
    expect(csvCell(42)).toBe('42');
  });
});

describe('users CSV export', () => {
  it('exports matching users with escaped fields and never a password hash', async () => {
    await admin.agent.patch(`/api/admin/users/${ann.user.id}`).send({ displayName: 'Zed, "Q"' });
    const res = await admin.agent.get('/api/admin/users').query({ format: 'csv', filter: 'all' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="?users-\d{4}-\d{2}-\d{2}\.csv"?$/);
    const lines = res.text.split('\r\n').filter(Boolean);
    expect(lines[0]).toBe('id,username,displayName,role,createdAt,bannedAt,banReason,suspendedUntil,strikes,messageCount,lastSeen');
    expect(lines.length).toBeGreaterThan(8);
    expect(res.text).toContain('"Zed, ""Q"""');
    expect(res.text).not.toMatch(/password/i);
    expect(res.text).not.toContain('$');
    const exported = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
    expect(lines.length - 1).toBe(exported);
  });

  it('honours the search and filter parameters', async () => {
    const res = await admin.agent.get('/api/admin/users').query({ format: 'csv', filter: 'admins' });
    const lines = res.text.split('\r\n').filter(Boolean).slice(1);
    expect(lines.length).toBeGreaterThanOrEqual(1);
    expect(lines.every((l) => ['owner', 'admin'].includes(l.split(',')[3]))).toBe(true);
  });
});

describe('admin transcript: around and before', () => {
  let conv;
  let ids;
  let other;

  beforeAll(async () => {
    conv = await createDM(dave, ben);
    ids = [];
    for (let i = 0; i < 60; i++) {
      const r = db.prepare('INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES (?,?,?,?)')
        .run(conv.id, dave.user.id, `m${i}`, now() + i);
      ids.push(Number(r.lastInsertRowid));
    }
    other = (await createDM(carol, ann)).id;
  });

  it('around=<id> returns a window centred on the message, in ascending order', async () => {
    const res = await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ around: ids[30], limit: 20 });
    expect(res.status).toBe(200);
    const got = res.body.messages.map((m) => m.id);
    expect(got).toHaveLength(20);
    expect(got).toContain(ids[30]);
    expect(got).toEqual([...got].sort((a, b) => a - b));
    expect(got[0]).toBe(ids[21]);
    expect(got.at(-1)).toBe(ids[40]);
    expect(res.body).toMatchObject({ hasMore: true, hasNewer: true });
  });

  it('around near the edges reports no older or no newer messages', async () => {
    const oldest = await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ around: ids[0], limit: 20 });
    expect(oldest.body.messages.map((m) => m.id)[0]).toBe(ids[0]);
    expect(oldest.body).toMatchObject({ hasMore: false, hasNewer: true });

    const newest = await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ around: ids[59], limit: 20 });
    expect(newest.body.messages.at(-1).id).toBe(ids[59]);
    expect(newest.body).toMatchObject({ hasMore: true, hasNewer: false });
  });

  it('after=<id> pages forwards in ascending order with hasNewer', async () => {
    const page = await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ after: ids[30], limit: 5 });
    expect(page.status).toBe(200);
    expect(page.body.messages.map((m) => m.id)).toEqual(ids.slice(31, 36));
    expect(page.body).toMatchObject({ hasNewer: true, hasMore: true });
    const last = await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ after: ids[57], limit: 5 });
    expect(last.body.messages.map((m) => m.id)).toEqual(ids.slice(58));
    expect(last.body.hasNewer).toBe(false);
  });

  it('around a message from another conversation is 404; before still pages backwards', async () => {
    const otherMsg = (await carol.agent.post(`/api/conversations/${other}/messages`).send({ body: 'elsewhere' })).body.message.id;
    expect((await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ around: otherMsg })).status).toBe(404);

    const before = await admin.agent.get(`/api/admin/conversations/${conv.id}/messages`).query({ before: ids[30], limit: 5 });
    expect(before.body.messages.map((m) => m.id)).toEqual(ids.slice(25, 30));
    expect(before.body).toMatchObject({ hasMore: true, hasNewer: true });
  });
});

describe('registration_mode wins over the legacy registration_open flag', () => {
  it('PATCH /settings with a registration_mode and registration_open together lets the mode win', async () => {
    const res = await settingsNow({ registration_open: false, registration_mode: 'invite' });
    expect(res.body).toMatchObject({ registration_mode: 'invite', registration_open: true });
    await settingsNow({ registration_mode: 'open' });
  });
});

describe('settings audit records a blocklist change by count', () => {
  it('audits a blocklist update by count, not by its contents', async () => {
    await settingsNow({ blocklist: [{ pattern: 'secretword', action: 'flag' }] });
    const entry = (await auditEntries({ action: 'settings.update' })).find((e) => e.details.changed?.includes('blocklist'));
    expect(entry.details.values.blocklist).toEqual({ count: 1 });
    expect(JSON.stringify(entry.details)).not.toContain('secretword');
    await settingsNow({ blocklist: [] });
  });
});
