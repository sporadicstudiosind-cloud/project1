import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM, PASSWORD, uniq } from './helpers.js';
import { db } from '../src/db.js';

// SPEC-v4: roles (owner/admin/mod/user), hierarchy, configurable permissions, owner-only keys, transfer,
// guardrails, username editing and Me.permissions. The first account of this file is the owner.

const app = createApp();
let owner;
let adminU;
let modU;
let userA;
let userB;
let userC;

const PERM_ERR = (perm) => expect.objectContaining({ error: 'You do not have permission to do that', permission: perm });
const patchUser = (actor, id, body) => actor.agent.patch(`/api/admin/users/${id}`).send(body);
const setSettings = (body) => owner.agent.patch('/api/admin/settings').send(body);
const auditEntries = async (query = {}) => (await owner.agent.get('/api/admin/audit').query({ page: 1, ...query })).body.entries;

async function withRole(role) {
  const u = await makeUser(app, { prefix: role });
  const res = await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role });
  expect(res.status).toBe(200);
  u.user.role = role;
  return u;
}

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'owner' });
  adminU = await withRole('admin');
  modU = await withRole('mod');
  userA = await makeUser(app, { prefix: 'ua' });
  userB = await makeUser(app, { prefix: 'ub' });
  userC = await makeUser(app, { prefix: 'uc' });
});

describe('bootstrap and roles endpoint', () => {
  it('the first account is the owner; later accounts are users', () => {
    expect(owner.user.role).toBe('owner');
    expect(userA.user.role).toBe('user');
    expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").get().n).toBe(1);
  });

  it('mods cannot see the permission matrix', async () => {
    const res = await modU.agent.get('/api/admin/roles');
    expect(res.status).toBe(403);
  });

  it('GET /api/admin/roles lists counts, admin/mod permissions and the key sets', async () => {
    const res = await owner.agent.get('/api/admin/roles');
    expect(res.status).toBe(200);
    expect(res.body.roles.map((r) => r.role)).toEqual(['owner', 'admin', 'mod', 'user']);
    expect(res.body.roles.find((r) => r.role === 'owner')).toMatchObject({ rank: 3, count: 1 });
    expect(res.body.permissions.admin).toHaveLength(25);
    expect(res.body.permissions.mod).toEqual(expect.arrayContaining(['view_dashboard', 'review_flags', 'hide_messages']));
    expect(res.body.allKeys).toHaveLength(29);
    expect(res.body.ownerOnly).toEqual(['manage_permissions', 'manage_safety', 'transfer_ownership']);
    expect((await userA.agent.get('/api/admin/roles')).status).toBe(403);
  });
});

describe('Me.permissions', () => {
  it('owner holds every key including owner-only; admin and mod hold their grants; user holds none', async () => {
    const me = (await owner.agent.get('/api/auth/me')).body.user;
    expect(me.permissions).toEqual(expect.arrayContaining(['manage_permissions', 'manage_safety', 'transfer_ownership', 'view_audit']));
    expect(me.permissions).toHaveLength(32);

    const admin = (await adminU.agent.get('/api/auth/me')).body.user;
    expect(admin.permissions).toContain('manage_roles');
    expect(admin.permissions).not.toContain('manage_safety');
    expect(admin.permissions).not.toContain('transfer_ownership');

    const mod = (await modU.agent.get('/api/auth/me')).body.user;
    // broadcast is a mod default now (announcements feed; see worker/migrations/0036).
    expect(mod.permissions.sort()).toEqual([
      'broadcast', 'delete_messages', 'hide_messages', 'logout_users', 'review_flags', 'suspend_users', 'view_audit', 'view_dashboard', 'view_deleted_messages',
      'view_users',
    ]);

    expect((await userA.agent.get('/api/auth/me')).body.user.permissions).toEqual([]);
  });
});

describe('hierarchy matrix (suspend as the probe action)', () => {
  let adminT;
  let modT;
  beforeAll(async () => {
    adminT = await withRole('admin');
    modT = await withRole('mod');
  });

  const suspend = (actor, target) => patchUser(actor, target.user.id, { suspendedUntil: Date.now() + 3600e3, reason: 'matrix probe' });

  it('owner may act on admins, mods and users', async () => {
    expect((await suspend(owner, adminT)).status).toBe(200);
    expect((await suspend(owner, modT)).status).toBe(200);
    expect((await suspend(owner, userB)).status).toBe(200);
  });

  it('admin may act on mods and users only, never on admins or the owner', async () => {
    expect((await suspend(adminU, modT)).status).toBe(200);
    expect((await suspend(adminU, userC)).status).toBe(200);
    expect((await suspend(adminU, adminT)).status).toBe(403);
    expect((await suspend(adminU, owner)).status).toBe(403);
  });

  it('mod may act on users only', async () => {
    expect((await suspend(modU, userA)).status).toBe(200);
    expect((await suspend(modU, modT)).status).toBe(403);
    expect((await suspend(modU, adminT)).status).toBe(403);
    expect((await suspend(modU, owner)).status).toBe(403);
  });

  it('a plain user cannot act on anyone (staff only)', async () => {
    expect((await patchUser(userA, userB.user.id, { suspendedUntil: Date.now() + 3600e3, reason: 'nope' })).status).toBe(403);
  });

  it('owner cannot be targeted by anyone, and self-actions stay refused', async () => {
    expect((await patchUser(owner, owner.user.id, { banned: true })).status).toBe(400);
    expect((await owner.agent.delete(`/api/admin/users/${owner.user.id}`).send({ reason: 'self' })).status).toBe(400);
  });
});

describe('permission 403s for a mod', () => {
  it('is refused routes outside its grants with the permission named', async () => {
    expect((await modU.agent.patch('/api/admin/settings').send({ app_name: 'Nope' }))).toMatchObject({ status: 403, body: PERM_ERR('manage_settings') });
    expect((await modU.agent.post('/api/admin/invites').send({}))).toMatchObject({ status: 403, body: PERM_ERR('manage_invites') });
    // Mods hold broadcast by default, so the announcement routes are open to them; the legacy banner route is too.
    expect((await modU.agent.get('/api/admin/conversations'))).toMatchObject({ status: 403, body: PERM_ERR('view_conversations') });
    expect((await modU.agent.get('/api/admin/audit').query({ format: 'csv' }))).toMatchObject({ status: 403, body: PERM_ERR('export_data') });
    expect((await patchUser(modU, userC.user.id, { role: 'user' }))).toMatchObject({ status: 403, body: PERM_ERR('manage_roles') });
    expect((await modU.agent.delete(`/api/admin/users/${userC.user.id}`).send({ reason: 'x' }))).toMatchObject({ status: 403, body: PERM_ERR('delete_users') });
    expect((await modU.agent.post(`/api/admin/users/${userC.user.id}/reset-password`).send({ newPassword: 'longenough1' }))).toMatchObject({ status: 403, body: PERM_ERR('reset_passwords') });
  });

  it('is allowed the routes in its grants', async () => {
    expect((await modU.agent.get('/api/admin/stats')).status).toBe(200);
    expect((await modU.agent.get('/api/admin/settings')).status).toBe(200);
    expect((await modU.agent.get('/api/admin/audit')).status).toBe(200);
    expect((await modU.agent.get('/api/admin/flags')).status).toBe(200);
  });
});

describe('configurable permissions and owner-only keys', () => {
  it('the owner grants a mod an extra permission, which takes effect at once', async () => {
    expect((await patchUser(modU, userA.user.id, { banned: true, banReason: 'spam' }))).toMatchObject({ status: 403 });
    const set = await setSettings({ role_permissions: { mod: ['view_dashboard', 'ban_users', 'suspend_users'] } });
    expect(set.status).toBe(200);
    expect(set.body.role_permissions.mod).toEqual(['view_dashboard', 'ban_users', 'suspend_users']);
    const ban = await patchUser(modU, userA.user.id, { banned: true, reason: 'spam wave' });
    expect(ban.status).toBe(200);
    expect(ban.body.bannedAt).toEqual(expect.any(Number));
    await patchUser(owner, userA.user.id, { banned: false });
    await setSettings({ role_permissions: { mod: ['view_dashboard', 'view_users', 'suspend_users', 'logout_users', 'review_flags', 'hide_messages', 'delete_messages', 'view_audit'] } });
  });

  it('owner-only keys are never grantable, and dropped silently when sent', async () => {
    const res = await setSettings({ role_permissions: { admin: ['manage_safety', 'view_users'], mod: ['transfer_ownership'] } });
    expect(res.status).toBe(200);
    expect(res.body.role_permissions.admin).toEqual(['view_users']);
    expect(res.body.role_permissions.mod).toEqual([]);
    expect((await adminU.agent.get('/api/auth/me')).body.user.permissions).not.toContain('manage_safety');
    await setSettings({ role_permissions: { admin: (await owner.agent.get('/api/admin/roles')).body.allKeys } });
  });

  it('unknown permission keys are refused; only the owner may change role_permissions or safety keys', async () => {
    expect((await setSettings({ role_permissions: { mod: ['not_a_key'] } })).status).toBe(400);
    expect(await adminU.agent.patch('/api/admin/settings').send({ role_permissions: { mod: ['view_users'] } }))
      .toMatchObject({ status: 403, body: PERM_ERR('manage_permissions') });
    expect(await adminU.agent.patch('/api/admin/settings').send({ safety_destructive_per_hour: 5 }))
      .toMatchObject({ status: 403, body: PERM_ERR('manage_safety') });
    expect((await adminU.agent.patch('/api/admin/settings').send({ app_name: 'Admin Renamed' })).status).toBe(200);
    await setSettings({ app_name: 'SillyChat' });
  });
});

describe('guardrails', () => {
  it('ban and suspend need a reason of at least 3 characters while safety_require_reason is on', async () => {
    const t = await makeUser(app, { prefix: 'rsn' });
    expect((await patchUser(owner, t.user.id, { banned: true })).body.error).toBe('Please give a reason');
    expect((await patchUser(owner, t.user.id, { banned: true, reason: 'ab' })).status).toBe(400);
    expect((await patchUser(owner, t.user.id, { suspendedUntil: Date.now() + 3600e3 })).body.error).toBe('Please give a reason');
    expect((await owner.agent.post('/api/admin/users/bulk').send({ ids: [t.user.id], action: 'ban' })).status).toBe(400);
    expect((await patchUser(owner, t.user.id, { banned: true, reason: 'valid reason' })).status).toBe(200);
  });

  it('no reason is needed once safety_require_reason is off', async () => {
    await setSettings({ safety_require_reason: false });
    try {
      const t = await makeUser(app, { prefix: 'norsn' });
      expect((await patchUser(owner, t.user.id, { banned: true })).status).toBe(200);
    } finally {
      await setSettings({ safety_require_reason: true });
    }
  });

  it('account deletion is owner-only by default, and a reason is required', async () => {
    const victim = await makeUser(app, { prefix: 'vic' });
    expect((await adminU.agent.delete(`/api/admin/users/${victim.user.id}`).send({ reason: 'cleanup' }))).toMatchObject({
      status: 403, body: { error: 'Only the owner can delete accounts' },
    });
    expect((await owner.agent.delete(`/api/admin/users/${victim.user.id}`)).body.error).toBe('Please give a reason');
    await setSettings({ safety_owner_only_delete: false });
    try {
      expect((await adminU.agent.delete(`/api/admin/users/${victim.user.id}`).send({ reason: 'cleanup' })).status).toBe(204);
    } finally {
      await setSettings({ safety_owner_only_delete: true });
    }
    expect((await auditEntries({ action: 'user.delete' })).some((e) => e.details.reason === 'cleanup')).toBe(true);
  });

  it('transcript reason: ?reason= is required when enabled and recorded in the audit', async () => {
    const dmA = await makeUser(app, { prefix: 'dma' });
    const dmB = await makeUser(app, { prefix: 'dmb' });
    const conv = await createDM(dmA, dmB);
    const sent = await dmA.agent.post(`/api/conversations/${conv.id}/messages`).send({ body: 'private' });
    expect(sent.status).toBe(201);
    await setSettings({ safety_transcript_reason: true });
    try {
      const url = `/api/admin/conversations/${conv.id}/messages`;
      expect((await owner.agent.get(url)).body.error).toBe('Please give a reason');
      const ok = await owner.agent.get(url).query({ reason: 'abuse report 42' });
      expect(ok.status).toBe(200);
      expect((await auditEntries({ action: 'view_conversation' })).some((e) => e.details.reason === 'abuse report 42')).toBe(true);
    } finally {
      await setSettings({ safety_transcript_reason: false });
    }
  });

  it('per-hour destructive budget: 429 with retryAfter for staff; the owner is exempt', async () => {
    const limited = await withRole('admin');
    await setSettings({ safety_destructive_per_hour: 2 });
    try {
      const t1 = await makeUser(app, { prefix: 'b1' });
      const t2 = await makeUser(app, { prefix: 'b2' });
      const t3 = await makeUser(app, { prefix: 'b3' });
      expect((await patchUser(limited, t1.user.id, { banned: true, reason: 'one' })).status).toBe(200);
      expect((await patchUser(limited, t2.user.id, { banned: true, reason: 'two' })).status).toBe(200);
      const blocked = await patchUser(limited, t3.user.id, { banned: true, reason: 'three' });
      expect(blocked.status).toBe(429);
      expect(blocked.body.error).toBe('Action limit reached: 2 per hour. Try again later or ask the owner to raise it.');
      expect(blocked.body.retryAfter).toEqual(expect.any(Number));
      expect(blocked.body.retryAfter).toBeGreaterThan(0);
      expect(blocked.headers['retry-after']).toBeDefined();
      // a bulk request that would exceed the remaining budget is refused whole
      expect((await limited.agent.post('/api/admin/users/bulk').send({ ids: [t3.user.id], action: 'suspend', hours: 1, reason: 'bulk' })).status).toBe(429);
      expect((await patchUser(owner, t3.user.id, { banned: true, reason: 'owner exempt' })).status).toBe(200);
    } finally {
      await setSettings({ safety_destructive_per_hour: 20 });
    }
  });
});

describe('username editing', () => {
  it('owner edits another account username, displayName and bio; audited with old and new values', async () => {
    const target = await makeUser(app, { prefix: 'ren' });
    const fresh = uniq('renamed');
    const res = await patchUser(owner, target.user.id, { username: fresh, displayName: 'Renamed', bio: 'hello' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ username: fresh, displayName: 'Renamed', bio: 'hello' });
    const entry = (await auditEntries({ action: 'user.edit' })).find((e) => e.target.id === target.user.id);
    expect(entry.details.changes.username).toEqual([target.user.username, fresh]);
    expect(entry.details.changes.displayName).toEqual([target.user.displayName, 'Renamed']);
  });

  it('conflicts (case-insensitive), validation and permission/hierarchy are enforced', async () => {
    expect((await patchUser(owner, userC.user.id, { username: userB.user.username.toUpperCase() })).body.error).toBe('Username is already taken');
    expect((await patchUser(owner, userC.user.id, { username: 'x' })).status).toBe(400);
    expect((await patchUser(owner, userC.user.id, { username: 'bad name!' })).status).toBe(400);
    expect((await patchUser(modU, userC.user.id, { displayName: 'Mod Edit' })).body).toMatchObject({ permission: 'edit_users' });
    expect((await patchUser(adminU, owner.user.id, { bio: 'nope' })).status).toBe(403);
    expect((await patchUser(adminU, adminU.user.id, { bio: 'self' })).status).toBe(403);
    expect((await patchUser(owner, owner.user.id, { displayName: 'Owner Name' })).status).toBe(200);
  });
});

describe('own username change (PATCH /api/users/me)', () => {
  it('changes the username, rejects conflicts and invalid names, and follows allow_username_change', async () => {
    const me = await makeUser(app, { prefix: 'selfname' });
    const next = uniq('selfnew');
    const ok = await me.agent.patch('/api/users/me').send({ username: next });
    expect(ok.status).toBe(200);
    expect(ok.body.user.username).toBe(next);

    expect((await me.agent.patch('/api/users/me').send({ username: userA.user.username })).body.error).toBe('Username is already taken');
    expect((await me.agent.patch('/api/users/me').send({ username: 'no' })).status).toBe(400);

    expect((await request(app).get('/api/meta')).body.allowUsernameChange).toBe(true);
    await setSettings({ allow_username_change: false });
    try {
      expect((await request(app).get('/api/meta')).body.allowUsernameChange).toBe(false);
      expect((await me.agent.patch('/api/users/me').send({ username: uniq('blocked') })).body.error).toBe('Username changes are turned off');
      // other profile fields still work while username changes are off
      expect((await me.agent.patch('/api/users/me').send({ displayName: 'Still me' })).status).toBe(200);
    } finally {
      await setSettings({ allow_username_change: true });
    }
  });
});

describe('ownership transfer', () => {
  it('is owner only, re-checks the password, and swaps the roles', async () => {
    expect(await adminU.agent.post('/api/admin/owner/transfer').send({ userId: userA.user.id, password: PASSWORD }))
      .toMatchObject({ status: 403, body: PERM_ERR('transfer_ownership') });
    expect((await owner.agent.post('/api/admin/owner/transfer').send({ userId: userA.user.id, password: 'wrong-password' })).status).toBe(401);
    expect((await owner.agent.post('/api/admin/owner/transfer').send({ userId: owner.user.id, password: PASSWORD })).status).toBe(400);
    expect((await owner.agent.post('/api/admin/owner/transfer').send({ userId: 999999, password: PASSWORD })).status).toBe(404);

    const banned = await makeUser(app, { prefix: 'bantgt' });
    await patchUser(owner, banned.user.id, { banned: true, reason: 'banned target' });
    expect((await owner.agent.post('/api/admin/owner/transfer').send({ userId: banned.user.id, password: PASSWORD })).status).toBe(400);

    const res = await owner.agent.post('/api/admin/owner/transfer').send({ userId: adminU.user.id, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.owner.id).toBe(adminU.user.id);
    expect(res.body.owner.role).toBe('owner');
    expect(res.body.previousOwner.role).toBe('admin');
    expect((await adminU.agent.get('/api/auth/me')).body.user.role).toBe('owner');
    expect((await owner.agent.get('/api/auth/me')).body.user.role).toBe('admin');
    expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").get().n).toBe(1);
    expect((await owner.agent.post('/api/admin/owner/transfer').send({ userId: userA.user.id, password: PASSWORD })).status).toBe(403);
    expect((await auditEntries({ action: 'owner.transfer' })).length).toBeGreaterThan(0);
  });
});

describe('KLIPY key is never audited', () => {
  it('settings.update audit omits klipy_api_key', async () => {
    const res = await setSettings({ klipy_api_key: 'SECRETKLIPYKEY123456' });
    expect(res.status).toBe(200);
    const entries = await auditEntries({ action: 'settings.update' });
    expect(JSON.stringify(entries)).not.toContain('SECRETKLIPYKEY123456');
    expect(entries[0].details.changed).toContain('klipy_api_key');
  });
});
