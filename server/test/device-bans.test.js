import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, uniq, PASSWORD } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();
const BLOCKED = 'Sign-ups from this device are paused while an account on it is suspended.';

const cookieOf = (res, name) => (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${name}=`));
const devOf = (res) => cookieOf(res, 'sc_dev')?.split(';')[0].slice('sc_dev='.length);
const signup = (agent, username = uniq('dv'), headers = {}) =>
  agent.post('/api/auth/register').set(headers).send({ username, password: PASSWORD });

let owner;
beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'own' });
  expect(owner.user.role).toBe('owner');
});

async function suspend(userId, until = Date.now() + 3600e3) {
  const res = await owner.agent.patch(`/api/admin/users/${userId}`).send({ suspendedUntil: until, reason: 'device ban test' });
  expect(res.status).toBe(200);
}

describe('device cookie', () => {
  it('is set on auth responses: random 128-bit hex, HttpOnly, SameSite=Lax, long-lived; echoed in x-sc-dev', async () => {
    const res = await signup(request(app));
    expect(res.status).toBe(201);
    const c = cookieOf(res, 'sc_dev');
    expect(c).toBeDefined();
    expect(devOf(res)).toMatch(/^[0-9a-f]{32}$/);
    expect(c.toLowerCase()).toContain('httponly');
    expect(c.toLowerCase()).toContain('samesite=lax');
    expect(c).toMatch(/Max-Age=34560000/);
    expect(res.headers['x-sc-dev']).toBe(devOf(res));
    // Only the hash is stored.
    const raw = db.prepare('SELECT COUNT(*) AS n FROM device_links WHERE device_hash = ?').get(devOf(res)).n;
    expect(raw).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM device_links WHERE user_id = ?').get(res.body.user.id).n).toBe(1);
  });

  it('is not re-set when the cookie is already present', async () => {
    const agent = request.agent(app);
    const first = await signup(agent);
    expect(devOf(first)).toBeDefined();
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(cookieOf(me, 'sc_dev')).toBeUndefined();
    expect(me.headers['x-sc-dev']).toBe(devOf(first));
  });
});

describe('sign-ups from a device with a suspended account', () => {
  it('are blocked while the suspension lasts, without naming the account, and the attempt is audited', async () => {
    const agent = request.agent(app);
    const victim = await signup(agent);
    expect(victim.status).toBe(201);
    await suspend(victim.body.user.id);

    const res = await signup(agent);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(BLOCKED);
    expect(JSON.stringify(res.body)).not.toContain(victim.body.user.username);

    const log = db.prepare("SELECT * FROM audit_log WHERE action = 'device.signup_blocked' AND target_id = ?").all(victim.body.user.id);
    expect(log.length).toBeGreaterThanOrEqual(1);

    // A different device is unaffected.
    expect((await signup(request(app))).status).toBe(201);
  });

  it('are allowed again once the suspension has expired', async () => {
    const agent = request.agent(app);
    const victim = await signup(agent);
    await suspend(victim.body.user.id);
    expect((await signup(agent)).status).toBe(403);
    db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(Date.now() - 1000, victim.body.user.id);
    expect((await signup(agent)).status).toBe(201);
  });

  it('are also blocked by a ban, and a banned account linked by a login attempt blocks its device', async () => {
    const banned = await makeUser(app, { prefix: 'ban' });
    const ban = await owner.agent.patch(`/api/admin/users/${banned.user.id}`).send({ banned: true, banReason: 'device ban test' });
    expect(ban.status).toBe(200);
    // A fresh device: the banned user's (correct) login is refused, but the device is now linked to them.
    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ username: banned.user.username, password: PASSWORD });
    expect(login.status).toBe(403);
    expect((await signup(agent)).status).toBe(403);
  });

  it('does not block logins: other accounts on the device (and the suspended one) still sign in', async () => {
    const agent = request.agent(app);
    const other = await signup(agent);
    const otherName = other.body.user.username;
    await agent.post('/api/auth/logout');
    const victim = await signup(agent);
    await suspend(victim.body.user.id);
    expect((await signup(agent)).status).toBe(403);

    const login = await agent.post('/api/auth/login').send({ username: otherName, password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.user.username).toBe(otherName);
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);

    const self = await agent.post('/api/auth/login').send({ username: victim.body.user.username, password: PASSWORD });
    expect(self.status).toBe(200);
  });

  it('uses the x-sc-dev header when the cookie was cleared, and re-sets the cookie', async () => {
    const agent = request.agent(app);
    const victim = await signup(agent);
    const dev = devOf(victim);
    await suspend(victim.body.user.id);

    // No cookie jar (cookie cleared), but the client still has the id in localStorage.
    const res = await signup(request(app), uniq('hd'), { 'x-sc-dev': dev });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(BLOCKED);
    expect(devOf(res)).toBe(dev);

    // Malformed header values are ignored (a fresh id is issued instead).
    const bad = await signup(request(app), uniq('hb'), { 'x-sc-dev': `${dev}x` });
    expect(bad.status).toBe(201);
    expect(devOf(bad)).not.toBe(dev);
    expect(devOf(bad)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('prefers the cookie over the header', async () => {
    const agent = request.agent(app);
    const victim = await signup(agent);
    const dev = devOf(victim);
    await suspend(victim.body.user.id);
    const clean = await signup(request(app));
    // Clean cookie + the blocked device's id in the header: the cookie wins.
    const res = await request(app).post('/api/auth/register')
      .set('Cookie', `sc_dev=${devOf(clean)}`).set('x-sc-dev', dev)
      .send({ username: uniq('pc'), password: PASSWORD });
    expect(res.status).toBe(201);
  });
});

describe('admin device controls', () => {
  it('shows the linked device count and lets the owner exempt or clear the links', async () => {
    const agent = request.agent(app);
    const victim = await signup(agent);
    const uid = victim.body.user.id;
    await suspend(uid);

    const detail = await owner.agent.get(`/api/admin/users/${uid}`);
    expect(detail.status).toBe(200);
    expect(detail.body.devices).toEqual({ devices: 1, exempt: 0, blocking: true });

    const ex = await owner.agent.post(`/api/admin/users/${uid}/devices`).send({ action: 'exempt' });
    expect(ex.status).toBe(200);
    expect(ex.body.devices).toEqual({ devices: 1, exempt: 1, blocking: false });
    expect((await signup(agent)).status).toBe(201);

    await owner.agent.post(`/api/admin/users/${uid}/devices`).send({ action: 'unexempt' });
    expect((await signup(agent)).status).toBe(403);

    const cl = await owner.agent.post(`/api/admin/users/${uid}/devices`).send({ action: 'clear' });
    expect(cl.body.devices).toEqual({ devices: 0, exempt: 0, blocking: false });
    expect((await signup(agent)).status).toBe(201);

    expect((await owner.agent.post(`/api/admin/users/${uid}/devices`).send({ action: 'nope' })).status).toBe(400);
  });

  it('is owner-only (manage_safety)', async () => {
    const adm = await makeUser(app, { prefix: 'adm' });
    expect((await owner.agent.patch(`/api/admin/users/${adm.user.id}`).send({ role: 'admin' })).status).toBe(200);
    const res = await adm.agent.post(`/api/admin/users/${owner.user.id}/devices`).send({ action: 'clear' });
    expect(res.status).toBe(403);
  });
});
