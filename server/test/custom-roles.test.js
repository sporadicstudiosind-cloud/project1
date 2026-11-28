import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from '../src/app.js';
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db, globalConversationId } from '../src/db.js';

// Custom roles: owner-defined roles with symbol/name/colour, extra permissions, perks and public stats.
// The first account of this file is the owner.

const app = createApp();
let owner;
let adminU;
let modU;
let helper; // plain user who gets a custom "Helper" role with moderation powers
let userB;
let userC;

const createRole = (actor, body) => actor.agent.post('/api/admin/custom-roles').send({ symbol: '★', color: '#3366ff', ...body });
const assign = (actor, userId, roleId) => actor.agent.post(`/api/admin/users/${userId}/custom-roles`).send({ roleId });
const unassign = (actor, userId, roleId) => actor.agent.delete(`/api/admin/users/${userId}/custom-roles/${roleId}`);
const me = async (u) => (await u.agent.get('/api/auth/me')).body.user;
const ban = (actor, id) => actor.agent.patch(`/api/admin/users/${id}`).send({ banned: true, reason: 'testing bans' });

async function withRole(role) {
  const u = await makeUser(app, { prefix: role });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'owner' });
  adminU = await withRole('admin');
  modU = await withRole('mod');
  helper = await makeUser(app, { prefix: 'helper' });
  userB = await makeUser(app, { prefix: 'ub' });
  userC = await makeUser(app, { prefix: 'uc' });
});

describe('creating roles', () => {
  it('is owner-only by default (admins lack manage_custom_roles) and needs a valid body', async () => {
    expect((await createRole(adminU, { name: 'Nope' })).status).toBe(403);
    expect((await createRole(helper, { name: 'Nope' })).status).toBe(403);
    expect((await createRole(owner, { name: 'x'.repeat(25) })).status).toBe(400);
    expect((await createRole(owner, { name: 'Bad', symbol: 'TOOLONG' })).status).toBe(400);
    expect((await createRole(owner, { name: 'Bad', color: 'red' })).status).toBe(400);
    expect((await createRole(owner, { name: 'Bad', permissions: ['fly'] })).status).toBe(400);
  });

  it('strips owner-only keys from the permissions', async () => {
    const res = await createRole(owner, { name: 'Sneaky', permissions: ['view_users', 'manage_permissions', 'transfer_ownership', 'manage_safety'] });
    expect(res.status).toBe(201);
    expect(res.body.role.permissions).toEqual(['view_users']);
    const stored = JSON.parse(db.prepare('SELECT permissions FROM custom_roles WHERE id = ?').get(res.body.role.id).permissions);
    expect(stored).toEqual(['view_users']);
    // A later edit cannot add them either.
    const patched = await owner.agent.patch(`/api/admin/custom-roles/${res.body.role.id}`).send({ permissions: ['manage_safety', 'ban_users'] });
    expect(patched.status).toBe(200);
    expect(patched.body.role.permissions).toEqual(['ban_users']);
    expect((await owner.agent.delete(`/api/admin/custom-roles/${res.body.role.id}`)).status).toBe(204);
  });

  it('admins hold assign_custom_roles by default, not manage_custom_roles', async () => {
    const perms = (await me(adminU)).permissions;
    expect(perms).toContain('assign_custom_roles');
    expect(perms).not.toContain('manage_custom_roles');
    expect((await me(owner)).permissions).toEqual(expect.arrayContaining(['assign_custom_roles', 'manage_custom_roles']));
  });
});

describe('effective permissions and hierarchy', () => {
  let helperRole;
  let seniorRole;

  beforeAll(async () => {
    helperRole = (await createRole(owner, { name: 'Helper', symbol: '🛟', permissions: ['view_users', 'ban_users', 'hide_messages'] })).body.role;
    seniorRole = (await createRole(owner, { name: 'Senior', symbol: '🌟' })).body.role; // created later = higher position
    expect(seniorRole.position).toBeGreaterThan(helperRole.position);
    expect((await assign(owner, helper.user.id, helperRole.id)).status).toBe(201);
  });

  it('a held role adds its permissions to the base role (union) and opens the console', async () => {
    expect((await me(helper)).permissions.sort()).toEqual(['ban_users', 'hide_messages', 'view_users']);
    expect((await helper.agent.get('/api/admin/users')).status).toBe(200);
    expect((await userB.agent.get('/api/admin/users')).status).toBe(403);

    expect((await assign(owner, modU.user.id, helperRole.id)).status).toBe(201);
    const modPerms = (await me(modU)).permissions;
    expect(modPerms).toEqual(expect.arrayContaining(['ban_users', 'review_flags', 'suspend_users']));
    expect((await unassign(owner, modU.user.id, helperRole.id)).status).toBe(200);
    expect((await me(modU)).permissions).not.toContain('ban_users');
  });

  it('a custom-role mod cannot act on a mod, an admin, the owner or themselves', async () => {
    expect((await ban(helper, modU.user.id)).status).toBe(403);
    expect((await ban(helper, adminU.user.id)).status).toBe(403);
    expect((await ban(helper, owner.user.id)).status).toBe(403);
    expect((await ban(helper, helper.user.id)).status).not.toBe(200);
  });

  it('nor on a plain user holding a higher (or the same) custom role', async () => {
    expect((await assign(owner, userC.user.id, seniorRole.id)).status).toBe(201);
    expect((await ban(helper, userC.user.id)).status).toBe(403);
    const peer = await makeUser(app, { prefix: 'peer' });
    expect((await assign(owner, peer.user.id, helperRole.id)).status).toBe(201);
    expect((await ban(helper, peer.user.id)).status).toBe(403);
  });

  it('but does reach plain users below them, and still cannot use powers the role lacks', async () => {
    const victim = await makeUser(app, { prefix: 'victim' });
    expect((await helper.agent.patch(`/api/admin/users/${victim.user.id}`).send({ suspendedUntil: Date.now() + 3600e3, reason: 'nope nope' })).status).toBe(403);
    expect((await ban(helper, victim.user.id)).status).toBe(200);
  });

  it('a mod whose ban power comes only from a custom role is held to the custom-role reach', async () => {
    expect((await assign(owner, modU.user.id, helperRole.id)).status).toBe(201);
    const otherMod = await withRole('mod');
    expect((await ban(modU, otherMod.user.id)).status).toBe(403);
    expect((await ban(modU, userC.user.id)).status).toBe(403); // userC holds Senior, above Helper
    const plain = await makeUser(app, { prefix: 'plain' });
    expect((await ban(modU, plain.user.id)).status).toBe(200);
    // Base-role powers keep their normal reach: suspending (a mod default) works on userC.
    expect((await modU.agent.patch(`/api/admin/users/${userC.user.id}`).send({ suspendedUntil: Date.now() + 60e3, reason: 'cool down' })).status).toBe(200);
    expect((await unassign(owner, modU.user.id, helperRole.id)).status).toBe(200);
  });

  it('custom-role message powers only reach messages of people below the actor', async () => {
    const general = globalConversationId('general');
    const post = async (u, body) => (await u.agent.post(`/api/conversations/${general}/messages`).send({ body })).body.message;
    const adminMsg = await post(adminU, 'admin says hi');
    const res = await helper.agent.post(`/api/admin/messages/${adminMsg.id}/hide`).send({ hidden: true });
    expect(res.status).toBe(403);
  });
});

describe('assigning roles', () => {
  let analyticsRole;
  let banRole;
  let assignerRole;
  let lowRole;

  beforeAll(async () => {
    lowRole = (await createRole(owner, { name: 'Low' })).body.role;
    analyticsRole = (await createRole(owner, { name: 'Analyst', permissions: ['view_analytics'] })).body.role;
    banRole = (await createRole(owner, { name: 'Banner', permissions: ['ban_users'] })).body.role;
    assignerRole = (await createRole(owner, { name: 'Assigner', permissions: ['assign_custom_roles', 'view_users'] })).body.role;
  });

  it('nobody can assign a role that grants a permission they lack', async () => {
    const target = await makeUser(app, { prefix: 'tgt' });
    const res = await assign(adminU, target.user.id, analyticsRole.id); // admins lack view_analytics by default
    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('view_analytics');
    expect((await assign(adminU, target.user.id, banRole.id)).status).toBe(201);
    expect((await assign(userB, target.user.id, lowRole.id)).status).toBe(403);
  });

  it('a custom-role assigner only hands out roles below their own highest role, to plain users below them', async () => {
    const assigner = await makeUser(app, { prefix: 'asg' });
    const target = await makeUser(app, { prefix: 'tgt' });
    expect((await assign(owner, assigner.user.id, assignerRole.id)).status).toBe(201);
    expect((await assign(assigner, target.user.id, lowRole.id)).status).toBe(201); // Low is below Assigner
    expect((await assign(assigner, target.user.id, assignerRole.id)).status).toBe(403); // not below: same role
    expect((await assign(assigner, modU.user.id, lowRole.id)).status).toBe(403); // a mod
    expect((await assign(assigner, assigner.user.id, lowRole.id)).status).toBe(403); // self
  });

  it('every change is audit-logged', async () => {
    const actions = db.prepare("SELECT action FROM audit_log WHERE action LIKE 'role.%' OR action LIKE 'user.custom_role_%'").all().map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['role.create', 'role.update', 'role.delete', 'user.custom_role_add', 'user.custom_role_remove']));
  });
});

describe('looks', () => {
  it('public users carry customRoles (highest first) and the name colour only from roles that colour names', async () => {
    const u = await makeUser(app, { prefix: 'looks' });
    const a = (await createRole(owner, { name: 'Alpha', symbol: 'A', color: '#aa0000' })).body.role;
    const b = (await createRole(owner, { name: 'Beta', symbol: 'B', color: '#00aa00', perks: { custom_name_color: true } })).body.role;
    await assign(owner, u.user.id, a.id);
    await assign(owner, u.user.id, b.id);
    let profile = (await userB.agent.get(`/api/users/${u.user.id}`)).body.user;
    expect(profile.customRoles.map((r) => r.name)).toEqual(['Beta', 'Alpha']);
    expect(profile.customRoles[0]).toEqual({ id: b.id, name: 'Beta', symbol: 'B', color: '#00aa00' });
    expect(profile.nameColor).toBe('#00aa00');
    // Reorder: Alpha on top. Alpha does not colour names, so the colour still comes from Beta.
    const all = (await owner.agent.get('/api/admin/custom-roles')).body.roles.map((r) => r.id);
    const order = [a.id, ...all.filter((id) => id !== a.id)];
    expect((await owner.agent.put('/api/admin/custom-roles/order').send({ ids: order })).status).toBe(200);
    expect((await adminU.agent.put('/api/admin/custom-roles/order').send({ ids: order })).status).toBe(403);
    profile = (await userB.agent.get(`/api/users/${u.user.id}`)).body.user;
    expect(profile.customRoles.map((r) => r.name)).toEqual(['Alpha', 'Beta']);
    expect(profile.nameColor).toBe('#00aa00');
    await owner.agent.patch(`/api/admin/custom-roles/${b.id}`).send({ perks: { custom_name_color: false } });
    expect((await userB.agent.get(`/api/users/${u.user.id}`)).body.user.nameColor).toBeNull();
  });
});

describe('perks', () => {
  let perkRole;
  let u;
  beforeAll(async () => {
    perkRole = (await createRole(owner, { name: 'Perky', perks: { bypass_slow_mode: true, longer_messages: true, bigger_uploads: true } })).body.role;
    u = await makeUser(app, { prefix: 'perk' });
  });

  it('longer_messages raises the body cap from 4000 to 8000', async () => {
    const dm = (await u.agent.post('/api/conversations').send({ type: 'dm', userId: userB.user.id })).body.conversation;
    const send = (body) => u.agent.post(`/api/conversations/${dm.id}/messages`).send({ body });
    expect((await send('x'.repeat(5000))).status).toBe(400);
    await assign(owner, u.user.id, perkRole.id);
    expect((await send('x'.repeat(5000))).status).toBe(201);
    expect((await send('x'.repeat(8001))).status).toBe(400);
    await unassign(owner, u.user.id, perkRole.id);
  });

  it('bypass_slow_mode skips slow mode', async () => {
    const general = globalConversationId('general'); // 5s slow mode
    const send = (who, body) => who.agent.post(`/api/conversations/${general}/messages`).send({ body });
    const plain = await makeUser(app, { prefix: 'slow' });
    expect((await send(plain, 'one')).status).toBe(201);
    expect((await send(plain, 'two')).status).toBe(429);
    await assign(owner, u.user.id, perkRole.id);
    expect((await send(u, 'one')).status).toBe(201);
    expect((await send(u, 'two')).status).toBe(201);
    await unassign(owner, u.user.id, perkRole.id);
  });

  it('bigger_uploads raises the upload cap from 10MB to 25MB', async () => {
    const big = Buffer.alloc(11 * 1024 * 1024, 1);
    const up = () => u.agent.post('/api/uploads').attach('file', big, { filename: 'big.bin', contentType: 'application/octet-stream' });
    const before = await up();
    expect(before.status).toBe(413);
    await assign(owner, u.user.id, perkRole.id);
    const after = await up();
    expect(after.status).toBe(201);
    fs.rmSync(path.join(UPLOAD_DIR, path.basename(after.body.url)), { force: true }); // other suites measure this folder
    await unassign(owner, u.user.id, perkRole.id);
  });
});

describe('stats', () => {
  it('are returned on the profile only when a held role enables them', async () => {
    const u = await makeUser(app, { prefix: 'stat' });
    const role = (await createRole(owner, { name: 'Stats' })).body.role;
    await assign(owner, u.user.id, role.id);
    const dm = (await u.agent.post('/api/conversations').send({ type: 'dm', userId: userB.user.id })).body.conversation;
    const msg = (await u.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'hello' })).body.message;
    await userB.agent.post(`/api/conversations/${dm.id}/messages/${msg.id}/reactions`).send({ emoji: '👍' });

    expect((await userB.agent.get(`/api/users/${u.user.id}`)).body.customRoleStats).toEqual([]);
    await owner.agent.patch(`/api/admin/custom-roles/${role.id}`).send({ stats: ['messages_sent', 'reactions_received', 'member_since'] });
    const stats = (await userB.agent.get(`/api/users/${u.user.id}`)).body.customRoleStats;
    expect(stats.map((s) => s.key)).toEqual(['member_since', 'messages_sent', 'reactions_received']);
    expect(stats.find((s) => s.key === 'messages_sent').value).toBe(1);
    expect(stats.find((s) => s.key === 'reactions_received').value).toBe(1);
    expect(stats.find((s) => s.key === 'member_since').value).toBe(u.user.createdAt);
    // Someone without the role shows none.
    expect((await u.agent.get(`/api/users/${userB.user.id}`)).body.customRoleStats).toEqual([]);
  });
});

describe('deletes cascade', () => {
  it('deleting a role removes every assignment; deleting a user removes theirs', async () => {
    const u = await makeUser(app, { prefix: 'casc' });
    const role = (await createRole(owner, { name: 'Gone' })).body.role;
    const keep = (await createRole(owner, { name: 'Kept' })).body.role;
    await assign(owner, u.user.id, role.id);
    await assign(owner, u.user.id, keep.id);
    expect((await owner.agent.delete(`/api/admin/custom-roles/${role.id}`)).status).toBe(204);
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_custom_roles WHERE role_id = ?').get(role.id).n).toBe(0);
    expect((await userB.agent.get(`/api/users/${u.user.id}`)).body.user.customRoles.map((r) => r.name)).toEqual(['Kept']);
    expect((await owner.agent.delete(`/api/admin/users/${u.user.id}`).send({ reason: 'cleanup test' })).status).toBe(204);
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_custom_roles WHERE user_id = ?').get(u.user.id).n).toBe(0);
  });
});

describe('caps', () => {
  it('at most 10 roles per person and 25 roles in total', async () => {
    const existing = db.prepare('SELECT COUNT(*) AS n FROM custom_roles').get().n;
    const made = [];
    for (let i = existing; i < 25; i++) {
      const res = await createRole(owner, { name: `Cap ${i}` });
      expect(res.status).toBe(201);
      made.push(res.body.role.id);
    }
    expect((await createRole(owner, { name: 'One too many' })).status).toBe(400);

    const u = await makeUser(app, { prefix: 'cap' });
    const ids = db.prepare('SELECT id FROM custom_roles ORDER BY id LIMIT 11').all().map((r) => r.id);
    for (const id of ids.slice(0, 10)) expect((await assign(owner, u.user.id, id)).status).toBe(201);
    expect((await assign(owner, u.user.id, ids[10])).status).toBe(400);
    for (const id of made) await owner.agent.delete(`/api/admin/custom-roles/${id}`);
  });

  it('signed-out callers get 401', async () => {
    expect((await request(app).get('/api/admin/custom-roles')).status).toBe(401);
  });
});

describe('custom-role powers do not reach storage clean-up', () => {
  it('view_system + delete_messages from a custom role alone cannot delete or purge files', async () => {
    const res = await createRole(owner, { name: 'Janitor', permissions: ['view_system', 'delete_messages'] });
    expect(res.status).toBe(201);
    const holder = await makeUser(app, { prefix: 'janitor' });
    expect((await assign(owner, holder.user.id, res.body.role.id)).status).toBe(201);
    expect((await holder.agent.get('/api/admin/system/files')).status).toBe(200); // reading is fine
    expect((await holder.agent.delete(`/api/admin/system/files/${'a'.repeat(32)}.png`)).status).toBe(403);
    expect((await holder.agent.post('/api/admin/system/purge').send({ kinds: ['unused'], olderThanDays: 1, dryRun: true })).status).toBe(403);
    await owner.agent.delete(`/api/admin/custom-roles/${res.body.role.id}`);
  });
});
