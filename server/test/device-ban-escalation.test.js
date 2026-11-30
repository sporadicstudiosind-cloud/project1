import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, uniq, PASSWORD } from './helpers.js';
import { db } from '../src/db.js';
import { invalidateDeviceBans } from '../src/devices.js';

const app = createApp();
const BLOCKED = 'This device has been blocked from SillyChat.';

const signup = (agent, username = uniq('db'), headers = {}) =>
  agent.post('/api/auth/register').set(headers).send({ username, password: PASSWORD });
const login = (agent, username) => agent.post('/api/auth/login').send({ username, password: PASSWORD });
const devOf = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('sc_dev='))?.split(';')[0].slice(7);

let owner;
beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'own' });
  expect(owner.user.role).toBe('owner');
});

/** A user on its own device (agent). */
async function deviceUser() {
  const agent = request.agent(app);
  const res = await signup(agent);
  expect(res.status).toBe(201);
  return { agent, user: res.body.user, dev: devOf(res) };
}

describe('device ban (escalation)', () => {
  it('blocks register, login and the session (/me) on that device; other devices are fine; audited', async () => {
    const v = await deviceUser();
    // The same account also signed in elsewhere (another device): that session is revoked but can sign in again.
    const elsewhere = request.agent(app);
    expect((await login(elsewhere, v.user.username)).status).toBe(200);

    const ban = await owner.agent.post(`/api/admin/users/${v.user.id}/device-ban`).send({ reason: 'evading', days: null });
    expect(ban.status).toBe(200);
    expect(ban.body.deviceBan.banned).toBe(2); // both devices the account was seen on
    expect(ban.body.deviceBan.expiresAt).toBeNull();
    expect(ban.body.deviceBan.reason).toBe('evading');

    const me = await v.agent.get('/api/auth/me');
    expect(me.status).toBe(403);
    expect(me.body).toEqual({ error: BLOCKED, deviceBlocked: true });
    expect((await v.agent.get('/api/conversations')).status).toBe(403);
    const l = await login(v.agent, v.user.username);
    expect(l.status).toBe(403);
    expect(l.body.deviceBlocked).toBe(true);
    // Wrong password from the banned device: same answer (no oracle).
    expect((await v.agent.post('/api/auth/login').send({ username: v.user.username, password: 'nopenopenope' })).status).toBe(403);
    const r = await signup(v.agent);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe(BLOCKED);
    // Cookie cleared, id still sent from localStorage: still blocked.
    expect((await signup(request(app), uniq('hd'), { 'x-sc-dev': v.dev })).status).toBe(403);

    // A device not linked to them is unaffected.
    const other = await deviceUser();
    expect((await other.agent.get('/api/auth/me')).status).toBe(200);

    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'device.banned' AND target_id = ?").get(v.user.id).n).toBe(1);
    // Throttled: many attempts above, at most one row per kind.
    const attempts = db.prepare("SELECT details FROM audit_log WHERE action = 'device.blocked_attempt'").all()
      .map((a) => JSON.parse(a.details).via);
    expect(attempts.filter((x) => x === 'login').length).toBe(1);
    expect(attempts.filter((x) => x === 'register').length).toBe(1);
  });

  it('revokes existing sessions of every account seen on the device', async () => {
    const v = await deviceUser();
    const elsewhere = request.agent(app);
    expect((await login(elsewhere, v.user.username)).status).toBe(200);
    // Use a device the ban will not cover for this check: ban only via a different account sharing v's device.
    const alt = await signup(v.agent);
    expect(alt.status).toBe(201);
    const ban = await owner.agent.post(`/api/admin/users/${alt.body.user.id}/device-ban`).send({});
    expect(ban.status).toBe(200);
    // v's session on the other (unbanned) device was revoked by the token bump.
    expect((await elsewhere.get('/api/auth/me')).status).toBe(401);
    expect((await login(elsewhere, v.user.username)).status).toBe(200);
  });

  it('expires', async () => {
    const v = await deviceUser();
    const ban = await owner.agent.post(`/api/admin/users/${v.user.id}/device-ban`).send({ days: 7 });
    expect(ban.status).toBe(200);
    expect(ban.body.deviceBan.expiresAt).toBeGreaterThan(Date.now() + 6 * 86400e3);
    expect((await login(v.agent, v.user.username)).status).toBe(403);
    db.prepare('UPDATE device_bans SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, v.user.id);
    invalidateDeviceBans();
    expect((await login(v.agent, v.user.username)).status).toBe(200);
    expect((await v.agent.get('/api/auth/me')).status).toBe(200);
    expect((await owner.agent.get(`/api/admin/users/${v.user.id}/device-ban`)).body.deviceBan.banned).toBe(0);
  });

  it('can be lifted, and the unban is audited', async () => {
    const v = await deviceUser();
    await owner.agent.post(`/api/admin/users/${v.user.id}/device-ban`).send({ days: 30 });
    expect((await login(v.agent, v.user.username)).status).toBe(403);
    // Lifting works even after the device links were cleared (the ban remembers the account it came from).
    await owner.agent.post(`/api/admin/users/${v.user.id}/devices`).send({ action: 'clear' });
    const un = await owner.agent.delete(`/api/admin/users/${v.user.id}/device-ban`);
    expect(un.status).toBe(200);
    expect(un.body.deviceBan.banned).toBe(0);
    expect((await login(v.agent, v.user.username)).status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'device.unbanned' AND target_id = ?").get(v.user.id).n).toBe(1);
  });

  it('lists the other accounts seen on the same devices (usernames only)', async () => {
    const v = await deviceUser();
    await v.agent.post('/api/auth/logout');
    const alt = await signup(v.agent);
    expect(alt.status).toBe(201);
    const unrelated = await deviceUser();
    const info = await owner.agent.get(`/api/admin/users/${v.user.id}/device-ban`);
    expect(info.status).toBe(200);
    expect(info.body.deviceBan.alts).toEqual([{ id: alt.body.user.id, username: alt.body.user.username }]);
    expect(JSON.stringify(info.body)).not.toContain(unrelated.user.username);
    expect(JSON.stringify(info.body)).not.toContain(v.dev);
  });

  it('is owner-only, refuses an unlinked account and the owner\'s own devices', async () => {
    const adm = await makeUser(app, { prefix: 'adm' });
    expect((await owner.agent.patch(`/api/admin/users/${adm.user.id}`).send({ role: 'admin' })).status).toBe(200);
    const v = await deviceUser();
    expect((await adm.agent.post(`/api/admin/users/${v.user.id}/device-ban`).send({})).status).toBe(403);
    expect((await adm.agent.get(`/api/admin/users/${v.user.id}/device-ban`)).status).toBe(403);
    expect((await owner.agent.post(`/api/admin/users/${owner.user.id}/device-ban`).send({})).status).toBe(400);
    expect((await owner.agent.post(`/api/admin/users/${v.user.id}/device-ban`).send({ days: 3 })).status).toBe(400);
    db.prepare('DELETE FROM device_links WHERE user_id = ?').run(v.user.id);
    const none = await owner.agent.post(`/api/admin/users/${v.user.id}/device-ban`).send({});
    expect(none.status).toBe(400);
    expect(none.body.error).toMatch(/No devices/);
  });
});
