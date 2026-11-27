import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env, UserRow } from '../env';
import { all, batch, first, now, stmt } from '../db';
import { body, idParam, HttpError, later, need, online, type Ctx } from '../http';
import { emitMany } from '../hub';
import { rolePermissionsOf } from '../settings';
import { toMe, toPublicUser } from '../serialize';
import { ALL_KEYS, OWNER_ONLY, canActOn, effectivePermissions, isSiteAdmin } from '../permissions';
import {
  CUSTOM_ROLE_CAPS, PERKS, STATS, NAME_MAX, SYMBOL_MAX, MESSAGE_MAX, MESSAGE_MAX_LONG, UPLOAD_MAX, UPLOAD_MAX_BIG,
  crCol, parseRole, rolesOf, topPosition, symbolLength, sanitizePerks, sanitizeStats, type HeldRole,
} from '../custom-roles';

// Custom roles admin API (port of server/src/routes/custom-roles.js), mounted inside /api/admin after requireAuth +
// requireStaff (so c.get('perms') / c.get('basePerms') are loaded and the caller row carries custom_roles_json).
//   GET    /custom-roles                    manage_custom_roles or assign_custom_roles
//   POST   /custom-roles                    manage_custom_roles
//   PATCH  /custom-roles/:id                manage_custom_roles
//   DELETE /custom-roles/:id                manage_custom_roles
//   PUT    /custom-roles/order {ids}        manage_custom_roles, owner/admin only (top first)
//   POST   /users/:id/custom-roles {roleId} assign_custom_roles
//   DELETE /users/:id/custom-roles/:roleId  assign_custom_roles
// Each write is one atomic batch with its audit row. Live updates go out after the response in ONE hub call.
const r = new Hono<AppEnv>();

const symbolField = z.string().trim().min(1).max(32).refine((s) => symbolLength(s) <= SYMBOL_MAX, `at most ${SYMBOL_MAX} characters`);
const colorField = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb colour').transform((s) => s.toLowerCase());
const KNOWN = new Set<string>([...ALL_KEYS, ...OWNER_ONLY]);
const permsField = z.array(z.string().max(64)).max(ALL_KEYS.length + OWNER_ONLY.length).superRefine((list, ctx) => {
  for (const k of list) if (!KNOWN.has(k)) ctx.addIssue({ code: 'custom', message: `unknown permission "${k}"` });
});
const perksField = z.strictObject(Object.fromEntries(PERKS.map((p) => [p, z.boolean().optional()])) as Record<(typeof PERKS)[number], z.ZodOptional<z.ZodBoolean>>);
const statsField = z.array(z.enum(STATS)).max(STATS.length);
const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(NAME_MAX),
  symbol: symbolField,
  color: colorField,
  permissions: permsField.default([]),
  perks: perksField.default({}),
  stats: statsField.default([]),
});
const patchSchema = createSchema.partial();
const orderSchema = z.strictObject({ ids: z.array(z.number().int().positive()).max(CUSTOM_ROLE_CAPS.total) });
const assignSchema = z.strictObject({ roleId: z.number().int().positive() });

/** Grantable keys only: owner-only keys are stripped here, whatever the client sent. */
const grantable = (list: readonly string[]) => ALL_KEYS.filter((k) => list.includes(k));

const ROLE_SELECT = `SELECT r.*, (SELECT COUNT(*) FROM user_custom_roles x WHERE x.role_id = r.id) AS member_count FROM custom_roles r`;
const serializeRole = (row: any) => {
  const role = parseRole(row);
  return { ...role, permissions: grantable(role.permissions), createdAt: row.created_at, memberCount: row.member_count ?? 0 };
};
const loadRole = async (db: D1Database, id: number) => {
  const row = await first<any>(db, `${ROLE_SELECT} WHERE r.id = ?`, id);
  return row ? { row, role: parseRole(row) } : null;
};
const listRoles = async (db: D1Database) => (await all<any>(db, `${ROLE_SELECT} ORDER BY r.position DESC, r.id`)).map(serializeRole);

const auditStmt = (env: Env, adminId: number, action: string, targetType: string, targetId: number | null, details: unknown) =>
  stmt(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    adminId, action, targetType, targetId, JSON.stringify(details), now());

/** Renumbers positions as n-1..0 keeping the current order (position desc, id asc). One statement. */
const RENUMBER = `UPDATE custom_roles SET position = (SELECT COUNT(*) FROM custom_roles c2
  WHERE c2.position < custom_roles.position OR (c2.position = custom_roles.position AND c2.id > custom_roles.id))`;

/** Below owner/admin, only roles strictly under the actor's own highest custom role can be touched. */
function assertRoleBelowActor(actor: UserRow, role: HeldRole, what = 'manage') {
  if (isSiteAdmin(actor.role)) return;
  if (!(role.position < topPosition(actor))) throw new HttpError(403, `You can only ${what} roles below your own highest role`);
}
/** 403 when `keys` include a permission the actor does not hold. */
function assertHoldsAll(c: Ctx, keys: string[]) {
  const mine = new Set(c.get('perms') ?? []);
  const lacking = keys.filter((k) => !mine.has(k));
  if (lacking.length) throw new HttpError(403, 'You cannot grant permissions you do not have', { permission: lacking[0] });
}

/**
 * Live update for role holders: their public profile to everyone who shares a (non-global) conversation with them,
 * and their account (permissions) to themselves. Three queries and one hub call, whatever the number of holders.
 */
async function refreshHolders(env: Env, on: Set<number>, holderIds: number[]) {
  const ids = [...new Set(holderIds)];
  if (!ids.length) return;
  const J = JSON.stringify(ids);
  const [rows, links, rp] = await Promise.all([
    all<any>(env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, J),
    all<{ holder: number; id: number }>(env.DB, `SELECT DISTINCT a.user_id AS holder, b.user_id AS id
      FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id
      WHERE a.user_id IN (SELECT value FROM json_each(?)) AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`, J),
    rolePermissionsOf(env),
  ]);
  const contacts = new Map<number, number[]>();
  for (const l of links) { if (!contacts.has(l.holder)) contacts.set(l.holder, []); contacts.get(l.holder)!.push(l.id); }
  const items = rows.flatMap((u) => [
    { userIds: [...new Set([u.id, ...(contacts.get(u.id) ?? [])])], event: 'user:updated', data: toPublicUser(u, on) },
    { userIds: [u.id], event: 'account:updated', data: toMe(u, on, effectivePermissions(u.role, rp, u)) },
  ]);
  await emitMany(env, items);
}
const holdersOf = async (db: D1Database, roleId: number) =>
  (await all<{ user_id: number }>(db, 'SELECT user_id FROM user_custom_roles WHERE role_id = ?', roleId)).map((x) => x.user_id);

r.get('/custom-roles', async (c) => {
  const perms = c.get('perms') ?? [];
  if (!perms.includes('manage_custom_roles') && !perms.includes('assign_custom_roles')) {
    throw new HttpError(403, 'You do not have permission to do that', { permission: 'manage_custom_roles' });
  }
  const top = topPosition(c.get('user'));
  return c.json({
    roles: await listRoles(c.env.DB),
    grantable: [...ALL_KEYS],
    perks: [...PERKS],
    stats: [...STATS],
    caps: { ...CUSTOM_ROLE_CAPS, name: NAME_MAX, symbol: SYMBOL_MAX },
    limits: { messageMax: MESSAGE_MAX, messageMaxLong: MESSAGE_MAX_LONG, uploadMax: UPLOAD_MAX, uploadMaxBig: UPLOAD_MAX_BIG },
    myTopPosition: Number.isFinite(top) ? top : null,
  });
});

r.post('/custom-roles', async (c) => {
  need(c, 'manage_custom_roles');
  const b = await body(c, createSchema);
  const env = c.env;
  const db = env.DB;
  const actor = c.get('user');
  const permissions = grantable(b.permissions);
  assertHoldsAll(c, permissions);
  const count = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM custom_roles');
  if ((count?.n ?? 0) >= CUSTOM_ROLE_CAPS.total) throw new HttpError(400, `You can have at most ${CUSTOM_ROLE_CAPS.total} custom roles`);
  // Owner/admin: new roles go on top. Anyone else: directly under their own highest role (or at the bottom).
  const top = topPosition(actor);
  const below = isSiteAdmin(actor.role) ? null : (Number.isFinite(top) ? top : 0);
  const values = [b.name, b.symbol, b.color, JSON.stringify(permissions), JSON.stringify(sanitizePerks(b.perks)), JSON.stringify(sanitizeStats(b.stats)), now()];
  const writes: D1PreparedStatement[] = [];
  if (below != null) writes.push(stmt(db, 'UPDATE custom_roles SET position = position + 1 WHERE position >= ?', below));
  // The cap is re-checked inside the INSERT so two racing creates cannot pass it together.
  writes.push(stmt(db, `INSERT INTO custom_roles (name, symbol, color, position, permissions, perks, stats, created_at)
    SELECT ?1, ?2, ?3, ${below != null ? '?8' : '(SELECT COALESCE(MAX(position), -1) + 1 FROM custom_roles)'}, ?4, ?5, ?6, ?7
    WHERE (SELECT COUNT(*) FROM custom_roles) < ?9`, ...values, below ?? 0, CUSTOM_ROLE_CAPS.total));
  const res = await batch(db, writes);
  const ins = res[res.length - 1];
  if (!ins.meta.changes) throw new HttpError(400, `You can have at most ${CUSTOM_ROLE_CAPS.total} custom roles`);
  const id = Number(ins.meta.last_row_id);
  await batch(db, [auditStmt(env, actor.id, 'role.create', 'custom_role', id, { name: b.name, symbol: b.symbol, color: b.color, permissions })]);
  const created = await loadRole(db, id);
  return c.json({ role: created ? serializeRole(created.row) : null }, 201);
});

r.patch('/custom-roles/:id', async (c) => {
  need(c, 'manage_custom_roles');
  const b = await body(c, patchSchema);
  const env = c.env;
  const db = env.DB;
  const actor = c.get('user');
  const found = await loadRole(db, idParam(c, 'id'));
  if (!found) throw new HttpError(404, 'Role not found');
  const { role } = found;
  assertRoleBelowActor(actor, role);
  const sets: string[] = [];
  const vals: unknown[] = [];
  const changes: Record<string, [unknown, unknown]> = {};
  const put = (col: string, value: unknown, before: unknown, stored: unknown = value) => { sets.push(`${col} = ?`); vals.push(stored); changes[col] = [before, value]; };
  if (b.name !== undefined && b.name !== role.name) put('name', b.name, role.name);
  if (b.symbol !== undefined && b.symbol !== role.symbol) put('symbol', b.symbol, role.symbol);
  if (b.color !== undefined && b.color !== role.color) put('color', b.color, role.color);
  if (b.permissions !== undefined) {
    const next = grantable(b.permissions);
    const before = grantable(role.permissions);
    // Only additions need the actor to hold them; keeping or removing someone else's grant is fine.
    assertHoldsAll(c, next.filter((k) => !before.includes(k)));
    if (next.join() !== before.join()) put('permissions', next, before, JSON.stringify(next));
  }
  if (b.perks !== undefined) {
    const next = sanitizePerks({ ...role.perks, ...b.perks });
    if (JSON.stringify(next) !== JSON.stringify(role.perks)) put('perks', next, role.perks, JSON.stringify(next));
  }
  if (b.stats !== undefined) {
    const next = sanitizeStats(b.stats);
    if (next.join() !== role.stats.join()) put('stats', next, role.stats, JSON.stringify(next));
  }
  if (sets.length) {
    await batch(db, [
      stmt(db, `UPDATE custom_roles SET ${sets.join(', ')} WHERE id = ?`, ...vals, role.id),
      auditStmt(env, actor.id, 'role.update', 'custom_role', role.id, { name: b.name ?? role.name, changes }),
    ]);
    // Stats only show on profile cards (fetched on open): a stats-only change needs no push.
    if (Object.keys(changes).some((k) => k !== 'stats')) {
      const [holders, on] = await Promise.all([holdersOf(db, role.id), online(c)]);
      later(c, refreshHolders(env, on, holders));
    }
  }
  const fresh = await loadRole(db, role.id);
  return c.json({ role: fresh ? serializeRole(fresh.row) : null });
});

r.put('/custom-roles/order', async (c) => {
  need(c, 'manage_custom_roles');
  const actor = c.get('user');
  if (!isSiteAdmin(actor.role)) throw new HttpError(403, 'Only the owner and admins can reorder roles');
  const { ids } = await body(c, orderSchema);
  const env = c.env;
  const db = env.DB;
  const current = (await all<{ id: number }>(db, 'SELECT id FROM custom_roles')).map((x) => x.id);
  if (ids.length !== current.length || new Set(ids).size !== ids.length || ids.some((id) => !current.includes(id))) {
    throw new HttpError(400, 'ids: must list every role exactly once');
  }
  const J = JSON.stringify(ids);
  await batch(db, [
    stmt(db, `UPDATE custom_roles SET position = (SELECT ? - 1 - CAST(j.key AS INTEGER) FROM json_each(?) j WHERE j.value = custom_roles.id)
      WHERE id IN (SELECT value FROM json_each(?))`, ids.length, J, J),
    auditStmt(env, actor.id, 'role.update', 'custom_role', null, { order: ids }),
  ]);
  const [holders, on] = await Promise.all([
    all<{ user_id: number }>(db, 'SELECT DISTINCT user_id FROM user_custom_roles'), online(c),
  ]);
  later(c, refreshHolders(env, on, holders.map((x) => x.user_id)));
  return c.json({ roles: await listRoles(db) });
});

r.delete('/custom-roles/:id', async (c) => {
  need(c, 'manage_custom_roles');
  const env = c.env;
  const db = env.DB;
  const actor = c.get('user');
  const found = await loadRole(db, idParam(c, 'id'));
  if (!found) throw new HttpError(404, 'Role not found');
  const { role } = found;
  assertRoleBelowActor(actor, role);
  const holders = await holdersOf(db, role.id);
  await batch(db, [
    // FK cascade removes the assignments too; the explicit delete keeps it true regardless.
    stmt(db, 'DELETE FROM user_custom_roles WHERE role_id = ?', role.id),
    stmt(db, 'DELETE FROM custom_roles WHERE id = ?', role.id),
    stmt(db, RENUMBER),
    auditStmt(env, actor.id, 'role.delete', 'custom_role', role.id, { name: role.name, symbol: role.symbol, holders: holders.length }),
  ]);
  later(c, refreshHolders(env, await online(c), holders));
  return c.body(null, 204);
});

/** Shared checks for adding/removing a role on a person. */
async function assignTarget(c: Ctx, roleId: number) {
  need(c, 'assign_custom_roles');
  const actor = c.get('user');
  const uid = idParam(c, 'id');
  const [target, found] = await Promise.all([
    first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, uid),
    loadRole(c.env.DB, roleId),
  ]);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) {
    if (actor.role !== 'owner') throw new HttpError(403, 'You cannot change your own roles');
  } else if (!canActOn(actor, target, 'assign_custom_roles', c.get('basePerms'))) {
    throw new HttpError(403, 'You cannot act on this user');
  }
  if (!found) throw new HttpError(404, 'Role not found');
  assertRoleBelowActor(actor, found.role, 'assign');
  return { actor, target, role: found.role };
}
const userRolesPayload = (u: any) => ({ customRoles: rolesOf(u).map((x) => ({ id: x.id, name: x.name, symbol: x.symbol, color: x.color })) });
const reloadUser = (db: D1Database, id: number) => first<any>(db, `SELECT u.id, ${crCol('u')} FROM users u WHERE u.id = ?`, id);

r.post('/users/:id/custom-roles', async (c) => {
  const { roleId } = await body(c, assignSchema);
  const { actor, target, role } = await assignTarget(c, roleId);
  assertHoldsAll(c, grantable(role.permissions));
  const held = rolesOf(target);
  if (held.some((x) => x.id === role.id)) return c.json(userRolesPayload(target));
  if (held.length >= CUSTOM_ROLE_CAPS.perUser) throw new HttpError(400, `A person can hold at most ${CUSTOM_ROLE_CAPS.perUser} custom roles`);
  const db = c.env.DB;
  const res = await batch(db, [
    stmt(db, `INSERT OR IGNORE INTO user_custom_roles (user_id, role_id, assigned_by, assigned_at)
      SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM user_custom_roles WHERE user_id = ?) < ?`,
      target.id, role.id, actor.id, now(), target.id, CUSTOM_ROLE_CAPS.perUser),
    stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
      SELECT ?, 'user.custom_role_add', 'user', ?, ?, ? WHERE changes() > 0`,
      actor.id, target.id, JSON.stringify({ roleId: role.id, name: role.name }), now()),
  ]);
  if (!res[0].meta.changes) throw new HttpError(400, `A person can hold at most ${CUSTOM_ROLE_CAPS.perUser} custom roles`);
  later(c, refreshHolders(c.env, await online(c), [target.id]));
  return c.json(userRolesPayload(await reloadUser(db, target.id)), 201);
});

r.delete('/users/:id/custom-roles/:roleId', async (c) => {
  const { actor, target, role } = await assignTarget(c, idParam(c, 'roleId'));
  const db = c.env.DB;
  const res = await batch(db, [
    stmt(db, 'DELETE FROM user_custom_roles WHERE user_id = ? AND role_id = ?', target.id, role.id),
    stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
      SELECT ?, 'user.custom_role_remove', 'user', ?, ?, ? WHERE changes() > 0`,
      actor.id, target.id, JSON.stringify({ roleId: role.id, name: role.name }), now()),
  ]);
  if (res[0].meta.changes) later(c, refreshHolders(c.env, await online(c), [target.id]));
  return c.json(userRolesPayload(await reloadUser(db, target.id)));
});

export default r;
