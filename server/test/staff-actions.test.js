import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { defaultRolePermissions, canViewStaffInfo } from '../src/permissions.js';

// GET /api/users/:id/staff-actions: the staff actions a profile card may offer. Same permission and hierarchy rules as
// the admin endpoints; [] without the profile_staff_actions permission. The first account of this file is the owner.

const app = createApp();
let owner;
let adminU;
let adminB;
let modU;
let helper; // plain user with a custom role that grants suspend_users + profile_staff_actions
let userB; // plain user, below helper's custom role
let userC; // plain user holding a custom role ranked above helper's
let plain;

const actionsOf = async (actor, target) => {
  const res = await actor.agent.get(`/api/users/${target.user.id}/staff-actions`);
  expect(res.status).toBe(200);
  return res.body.actions;
};
const setRolePerms = async (patch) => {
  const res = await owner.agent.patch('/api/admin/settings').send({ role_permissions: patch });
  expect(res.status).toBe(200);
};

async function withRole(role) {
  const u = await makeUser(app, { prefix: role });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'owner' });
  adminU = await withRole('admin');
  adminB = await withRole('admin');
  modU = await withRole('mod');
  helper = await makeUser(app, { prefix: 'helper' });
  userB = await makeUser(app, { prefix: 'ub' });
  userC = await makeUser(app, { prefix: 'uc' });
  plain = await makeUser(app, { prefix: 'plain' });

  const low = await owner.agent.post('/api/admin/custom-roles')
    .send({ name: 'Helper', symbol: '★', color: '#3366ff', permissions: ['suspend_users', 'profile_staff_actions'] });
  expect(low.status).toBe(201);
  const high = await owner.agent.post('/api/admin/custom-roles').send({ name: 'Elder', symbol: '◆', color: '#aa3366', permissions: [] });
  expect(high.status).toBe(201);
  const roles = high.body.roles ?? (await owner.agent.get('/api/admin/custom-roles')).body.roles;
  const helperRole = roles.find((r) => r.name === 'Helper');
  const elderRole = roles.find((r) => r.name === 'Elder');
  expect(helperRole.position).toBeLessThan(elderRole.position);
  expect((await owner.agent.post(`/api/admin/users/${helper.user.id}/custom-roles`).send({ roleId: helperRole.id })).status).toBe(201);
  expect((await owner.agent.post(`/api/admin/users/${userC.user.id}/custom-roles`).send({ roleId: elderRole.id })).status).toBe(201);
});

describe('GET /api/users/:id/staff-actions', () => {
  it('404 for an unknown user, 401 when signed out', async () => {
    expect((await plain.agent.get('/api/users/999999/staff-actions')).status).toBe(404);
    const anon = (await import('supertest')).default(app);
    expect((await anon.get(`/api/users/${userB.user.id}/staff-actions`)).status).toBe(401);
  });

  it('non-staff get []', async () => {
    expect(await actionsOf(plain, userB)).toEqual([]);
    expect(await actionsOf(userB, plain)).toEqual([]);
  });

  it('profile_staff_actions is a grantable key: on for admins and off for mods by default', () => {
    const d = defaultRolePermissions();
    expect(d.admin).toContain('profile_staff_actions');
    expect(d.mod).not.toContain('profile_staff_actions');
  });

  it('a mod with default settings gets []', async () => {
    expect(await actionsOf(modU, userB)).toEqual([]);
  });

  it('a mod granted the key sees mod-level actions on a user but none on an admin', async () => {
    const mod = defaultRolePermissions().mod;
    await setRolePerms({ mod: [...mod, 'profile_staff_actions'] });
    const res = await modU.agent.get(`/api/users/${userB.user.id}/staff-actions`);
    expect(res.body.actions).toEqual(['suspend', 'logout']);
    expect(res.body.target).toMatchObject({ id: userB.user.id, role: 'user', bannedAt: null });
    expect(typeof res.body.requireReason).toBe('boolean');
    expect(await actionsOf(modU, adminU)).toEqual([]);
    expect(await actionsOf(modU, owner)).toEqual([]);
    // What the card offers, the endpoint accepts.
    expect((await modU.agent.post(`/api/admin/users/${userB.user.id}/logout-all`)).status).toBe(204);
    await setRolePerms({ mod });
  });

  it('an admin sees admin-level actions on users and mods, none on another admin or the owner', async () => {
    const onUser = await actionsOf(adminU, userB);
    expect(onUser).toEqual(['suspend', 'ban', 'logout', 'reset_password', 'edit', 'change_role', 'custom_roles', 'restore_general']);
    const res = await adminU.agent.get(`/api/users/${modU.user.id}/staff-actions`);
    expect(res.body.actions).toContain('ban');
    expect(res.body.assignableRoles).toEqual(['mod', 'user']);
    expect(await actionsOf(adminU, adminB)).toEqual([]);
    expect(await actionsOf(adminU, owner)).toEqual([]);
    // The server refuses the same thing the card hides.
    expect((await adminU.agent.post(`/api/admin/users/${owner.user.id}/logout-all`)).status).toBe(403);
  });

  it('an admin with the key removed gets [], but keeps the admin console endpoints', async () => {
    const admin = defaultRolePermissions().admin;
    await setRolePerms({ admin: admin.filter((k) => k !== 'profile_staff_actions') });
    expect(await actionsOf(adminU, userB)).toEqual([]);
    expect((await adminU.agent.post(`/api/admin/users/${userB.user.id}/logout-all`)).status).toBe(204);
    await setRolePerms({ admin });
    expect(await actionsOf(adminU, userB)).toContain('ban');
  });

  it('the owner always holds the key and can act on admins', async () => {
    await setRolePerms({ admin: [], mod: [] });
    const onAdmin = await actionsOf(owner, adminU);
    expect(onAdmin).toEqual(expect.arrayContaining(['suspend', 'ban', 'change_role']));
    await setRolePerms(defaultRolePermissions());
  });

  it('a custom-role holder sees only their granted actions, and only on lower targets', async () => {
    expect(await actionsOf(helper, userB)).toEqual(['suspend']);
    expect(await actionsOf(helper, userC)).toEqual([]); // userC holds a higher custom role
    expect(await actionsOf(helper, modU)).toEqual([]); // never staff
    expect(await actionsOf(helper, owner)).toEqual([]);
    const until = Date.now() + 3600e3;
    expect((await helper.agent.patch(`/api/admin/users/${userB.user.id}`).send({ suspendedUntil: until, reason: 'testing' })).status).toBe(200);
    expect((await helper.agent.patch(`/api/admin/users/${userC.user.id}`).send({ suspendedUntil: until, reason: 'testing' })).status).toBe(403);
    const res = await helper.agent.get(`/api/users/${userB.user.id}/staff-actions`);
    expect(res.body.target.suspendedUntil).toBe(until);
    expect((await owner.agent.patch(`/api/admin/users/${userB.user.id}`).send({ suspendedUntil: null })).status).toBe(200);
  });

  it('self -> no actions, for everyone including the owner', async () => {
    expect(await actionsOf(owner, owner)).toEqual([]);
    expect(await actionsOf(adminU, adminU)).toEqual([]);
    expect(await actionsOf(helper, helper)).toEqual([]);
  });
});

// Owner decision: mods and custom-role holders may VIEW staff-only profile data (staff section, notes, flags) only on
// targets whose base role is plain 'user'; admins see mods and users; the owner sees everyone.
describe('staff data visibility (canViewStaffInfo)', () => {
  const visibleOf = async (actor, target) => {
    const res = await actor.agent.get(`/api/users/${target.user.id}/staff-actions`);
    expect(res.status).toBe(200);
    return res.body;
  };

  it('pure helper follows the rank rule', () => {
    const o = { id: 1, role: 'owner' };
    const a = { id: 2, role: 'admin' };
    const a2 = { id: 3, role: 'admin' };
    const m = { id: 4, role: 'mod' };
    const u = { id: 5, role: 'user' };
    expect([o, a, a2, m, u].every((t) => canViewStaffInfo(o, t))).toBe(true);
    expect([canViewStaffInfo(a, o), canViewStaffInfo(a, a2), canViewStaffInfo(a, m), canViewStaffInfo(a, u)]).toEqual([false, false, true, true]);
    expect([canViewStaffInfo(m, o), canViewStaffInfo(m, a), canViewStaffInfo(m, { id: 9, role: 'mod' }), canViewStaffInfo(m, u)]).toEqual([false, false, false, true]);
    expect(canViewStaffInfo(a, a)).toBe(false);
    expect(canViewStaffInfo(null, u)).toBe(false);
  });

  it('a mod sees the staff section on users only, even without profile_staff_actions', async () => {
    const onUser = await visibleOf(modU, userB);
    expect(onUser.visible).toBe(true);
    expect(onUser.target).toMatchObject({ id: userB.user.id, role: 'user' });
    for (const t of [adminU, owner]) {
      const res = await visibleOf(modU, t);
      expect(res).toEqual({ actions: [], visible: false });
    }
  });

  it('a custom-role holder sees users (even ones with a higher custom role) but never staff', async () => {
    expect((await visibleOf(helper, userB)).visible).toBe(true);
    const onHigher = await visibleOf(helper, userC);
    expect(onHigher.visible).toBe(true);
    expect(onHigher.actions).toEqual([]); // viewing is not acting
    for (const t of [modU, adminU, owner]) expect(await visibleOf(helper, t)).toEqual({ actions: [], visible: false });
  });

  it('an admin sees mods and users, not other admins or the owner; the owner sees everyone', async () => {
    expect((await visibleOf(adminU, modU)).visible).toBe(true);
    expect((await visibleOf(adminU, userB)).visible).toBe(true);
    expect((await visibleOf(adminU, adminB)).visible).toBe(false);
    expect((await visibleOf(adminU, owner)).visible).toBe(false);
    for (const t of [adminU, modU, userB]) expect((await visibleOf(owner, t)).visible).toBe(true);
  });

  it('plain users and yourself -> not visible', async () => {
    expect((await visibleOf(plain, userB)).visible).toBe(false);
    expect((await visibleOf(modU, modU)).visible).toBe(false);
  });

  it('admin notes and flags on staff targets come back empty for those below them', async () => {
    const note = await owner.agent.post(`/api/admin/users/${adminB.user.id}/notes`).send({ body: 'admin-only note' });
    expect(note.status).toBe(201);
    const onUser = await owner.agent.post(`/api/admin/users/${userB.user.id}/notes`).send({ body: 'user note' });
    expect(onUser.status).toBe(201);

    // Owner: everything.
    expect((await owner.agent.get(`/api/admin/users/${adminB.user.id}/notes`)).body.notes.map((n) => n.id)).toContain(note.body.note.id);
    // Another admin: hidden (no error).
    const byAdmin = await adminU.agent.get(`/api/admin/users/${adminB.user.id}/notes`);
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.body.notes).toEqual([]);
    const detail = await adminU.agent.get(`/api/admin/users/${adminB.user.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.notes).toEqual([]);
    expect(detail.body.flags).toEqual([]);
    expect(detail.body.staffInfoHidden).toBe(true);
    // Mod on an admin: hidden; mod on a user: visible.
    expect((await modU.agent.get(`/api/admin/users/${adminB.user.id}/notes`)).body.notes).toEqual([]);
    const modOnUser = await modU.agent.get(`/api/admin/users/${userB.user.id}`);
    expect(modOnUser.body.notes.map((n) => n.id)).toContain(onUser.body.note.id);
    expect(modOnUser.body.staffInfoHidden).toBeUndefined();
    // Admin on a user: visible.
    expect((await adminU.agent.get(`/api/admin/users/${userB.user.id}/notes`)).body.notes.map((n) => n.id)).toContain(onUser.body.note.id);
  });
});
