import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now } from '../db.js';
import { validate, assertPerm, HttpError } from '../middleware.js';
import { audit } from '../settings.js';
import { toMe, toPublicUser } from '../serialize.js';
import { emitToUser, syncStaffRoom } from '../socket.js';
import { ALL_KEYS, OWNER_ONLY, canActOn, effectivePermissions, isOwner, isSiteAdmin } from '../permissions.js';
import {
  CUSTOM_ROLE_CAPS, PERKS, STATS, NAME_MAX, SYMBOL_MAX, MESSAGE_MAX, MESSAGE_MAX_LONG, UPLOAD_MAX, UPLOAD_MAX_BIG,
  allCustomRoles, customRoleById, customRolesOf, customRoleCounts, topCustomPosition, invalidateCustomRoles,
  symbolLength, sanitizePerks, sanitizeStats,
} from '../custom-roles.js';

// Custom roles admin API, mounted inside /api/admin (after requireAuth + requireStaff). Mirrors worker/src/routes/custom-roles.ts.
//   GET    /custom-roles                    manage_custom_roles or assign_custom_roles
//   POST   /custom-roles                    manage_custom_roles
//   PATCH  /custom-roles/:id                manage_custom_roles
//   DELETE /custom-roles/:id                manage_custom_roles
//   PUT    /custom-roles/order {ids}        manage_custom_roles, owner/admin only (top first)
//   POST   /users/:id/custom-roles {roleId} assign_custom_roles
//   DELETE /users/:id/custom-roles/:roleId  assign_custom_roles
// Below owner/admin, a manager or assigner only touches roles positioned under their own highest custom role, and
// nobody can put a permission they lack into a role or onto a person.
const router = Router();
const ioOf = (req) => req.app.get('io');

const parseId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
};

const symbolField = z.string().trim().min(1).max(32).refine((s) => symbolLength(s) <= SYMBOL_MAX, `at most ${SYMBOL_MAX} characters`);
const colorField = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb colour').transform((s) => s.toLowerCase());
const permsField = z.array(z.string().max(64)).max(ALL_KEYS.length + OWNER_ONLY.length).superRefine((list, ctx) => {
  for (const k of list) if (!ALL_KEYS.includes(k) && !OWNER_ONLY.includes(k)) ctx.addIssue({ code: 'custom', message: `unknown permission "${k}"` });
});
const perksField = z.strictObject(Object.fromEntries(PERKS.map((p) => [p, z.boolean().optional()])));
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
const grantable = (list) => ALL_KEYS.filter((k) => list.includes(k));

/** A role as the admin API returns it. */
const serializeRole = (r, counts = customRoleCounts()) => ({
  id: r.id, name: r.name, symbol: r.symbol, color: r.color, position: r.position,
  permissions: grantable(r.permissions), perks: r.perks, stats: r.stats, createdAt: r.createdAt, memberCount: counts.get(r.id) ?? 0,
});

/** Below owner/admin, only roles strictly under the actor's own highest custom role can be touched. */
function assertRoleBelowActor(actor, role) {
  if (isSiteAdmin(actor)) return;
  if (!(role.position < topCustomPosition(actor.id))) throw new HttpError(403, 'You can only manage roles below your own highest role');
}
/** 403 when `keys` include a permission the actor does not hold. */
function assertHoldsAll(actor, keys) {
  const mine = new Set(effectivePermissions(actor));
  const lacking = keys.filter((k) => !mine.has(k));
  if (lacking.length) throw new HttpError(403, 'You cannot grant permissions you do not have', { permission: lacking[0] });
}

/** Live update for every holder of a role: public profile to their contacts, account (permissions) to themselves. */
function refreshHolders(io, userIds) {
  for (const uid of userIds) refreshUser(io, uid);
}
function refreshUser(io, uid) {
  if (!io) return;
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  if (u) {
    // Role badges show on messages in the site-wide (global) chats too, where every signed-in user can see them, so
    // the public profile goes to every connected socket (not only people sharing a private conversation).
    io.emit('user:updated', toPublicUser(u));
    emitToUser(io, uid, 'account:updated', toMe(u));
  }
  syncStaffRoom(io, uid);
}
const holdersOf = (roleId) => db.prepare('SELECT user_id FROM user_custom_roles WHERE role_id = ?').all(roleId).map((r) => r.user_id);
/** Rewrites positions as n-1..0 in the given order (top first). */
function renumber(ids) {
  const set = db.prepare('UPDATE custom_roles SET position = ? WHERE id = ?');
  ids.forEach((id, i) => set.run(ids.length - 1 - i, id));
}

router.get('/custom-roles', (req, res) => {
  const mine = new Set(effectivePermissions(req.user));
  if (!mine.has('manage_custom_roles') && !mine.has('assign_custom_roles')) {
    throw new HttpError(403, 'You do not have permission to do that', { permission: 'manage_custom_roles' });
  }
  const counts = customRoleCounts();
  res.json({
    roles: allCustomRoles().map((r) => serializeRole(r, counts)),
    grantable: [...ALL_KEYS],
    perks: [...PERKS],
    stats: [...STATS],
    caps: { ...CUSTOM_ROLE_CAPS, name: NAME_MAX, symbol: SYMBOL_MAX },
    limits: { messageMax: MESSAGE_MAX, messageMaxLong: MESSAGE_MAX_LONG, uploadMax: UPLOAD_MAX, uploadMaxBig: UPLOAD_MAX_BIG },
    myTopPosition: Number.isFinite(topCustomPosition(req.user.id)) ? topCustomPosition(req.user.id) : null,
  });
});

router.post('/custom-roles', validate(createSchema), (req, res) => {
  const actor = req.user;
  assertPerm(actor, 'manage_custom_roles');
  const b = req.body;
  const permissions = grantable(b.permissions);
  assertHoldsAll(actor, permissions);
  const id = tx(() => {
    if (db.prepare('SELECT COUNT(*) AS n FROM custom_roles').get().n >= CUSTOM_ROLE_CAPS.total) {
      throw new HttpError(400, `You can have at most ${CUSTOM_ROLE_CAPS.total} custom roles`);
    }
    // Owner/admin: new roles go on top. Anyone else: directly under their own highest role (or at the bottom).
    let position;
    if (isSiteAdmin(actor)) {
      position = (db.prepare('SELECT MAX(position) AS p FROM custom_roles').get().p ?? -1) + 1;
    } else {
      const top = topCustomPosition(actor.id);
      position = Number.isFinite(top) ? top : 0;
      db.prepare('UPDATE custom_roles SET position = position + 1 WHERE position >= ?').run(position);
    }
    const info = db.prepare(`INSERT INTO custom_roles (name, symbol, color, position, permissions, perks, stats, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(b.name, b.symbol, b.color, position, JSON.stringify(permissions),
      JSON.stringify(sanitizePerks(b.perks)), JSON.stringify(sanitizeStats(b.stats)), now());
    const rid = Number(info.lastInsertRowid);
    audit(actor.id, 'role.create', 'custom_role', rid, { name: b.name, symbol: b.symbol, color: b.color, permissions });
    return rid;
  });
  invalidateCustomRoles();
  // Positions above may have shifted (non-admin create): holders of shifted roles see the same order, so no push.
  res.status(201).json({ role: serializeRole(customRoleById(id)) });
});

router.patch('/custom-roles/:id', validate(patchSchema), (req, res) => {
  const actor = req.user;
  assertPerm(actor, 'manage_custom_roles');
  const role = customRoleById(parseId(req.params.id));
  if (!role) throw new HttpError(404, 'Role not found');
  assertRoleBelowActor(actor, role);
  const b = req.body;
  const sets = [];
  const vals = [];
  const changes = {};
  const put = (col, value, label, before) => { sets.push(`${col} = ?`); vals.push(value); changes[label] = [before, value]; };
  if (b.name !== undefined && b.name !== role.name) put('name', b.name, 'name', role.name);
  if (b.symbol !== undefined && b.symbol !== role.symbol) put('symbol', b.symbol, 'symbol', role.symbol);
  if (b.color !== undefined && b.color !== role.color) put('color', b.color, 'color', role.color);
  if (b.permissions !== undefined) {
    const next = grantable(b.permissions);
    const before = grantable(role.permissions);
    // Only additions need the actor to hold them; keeping or removing someone else's grant is fine.
    assertHoldsAll(actor, next.filter((k) => !before.includes(k)));
    if (next.join() !== before.join()) {
      sets.push('permissions = ?'); vals.push(JSON.stringify(next)); changes.permissions = [before, next];
    }
  }
  if (b.perks !== undefined) {
    const next = sanitizePerks({ ...role.perks, ...b.perks });
    if (JSON.stringify(next) !== JSON.stringify(role.perks)) { sets.push('perks = ?'); vals.push(JSON.stringify(next)); changes.perks = [role.perks, next]; }
  }
  if (b.stats !== undefined) {
    const next = sanitizeStats(b.stats);
    if (next.join() !== role.stats.join()) { sets.push('stats = ?'); vals.push(JSON.stringify(next)); changes.stats = [role.stats, next]; }
  }
  if (sets.length) {
    tx(() => {
      db.prepare(`UPDATE custom_roles SET ${sets.join(', ')} WHERE id = ?`).run(...vals, role.id);
      audit(actor.id, 'role.update', 'custom_role', role.id, { name: b.name ?? role.name, changes });
    });
    invalidateCustomRoles();
    // Stats only show on profile cards (fetched on open): no push needed for a stats-only change.
    if (Object.keys(changes).some((k) => k !== 'stats')) refreshHolders(ioOf(req), holdersOf(role.id));
  }
  res.json({ role: serializeRole(customRoleById(role.id)) });
});

router.delete('/custom-roles/:id', (req, res) => {
  const actor = req.user;
  assertPerm(actor, 'manage_custom_roles');
  const role = customRoleById(parseId(req.params.id));
  if (!role) throw new HttpError(404, 'Role not found');
  assertRoleBelowActor(actor, role);
  const holders = holdersOf(role.id);
  tx(() => {
    // ON DELETE CASCADE removes the assignments; the explicit delete keeps it true without foreign keys too.
    db.prepare('DELETE FROM user_custom_roles WHERE role_id = ?').run(role.id);
    db.prepare('DELETE FROM custom_roles WHERE id = ?').run(role.id);
    renumber(db.prepare('SELECT id FROM custom_roles ORDER BY position DESC, id').all().map((r) => r.id));
    audit(actor.id, 'role.delete', 'custom_role', role.id, { name: role.name, symbol: role.symbol, holders: holders.length });
  });
  invalidateCustomRoles();
  refreshHolders(ioOf(req), holders);
  res.status(204).end();
});

router.put('/custom-roles/order', validate(orderSchema), (req, res) => {
  const actor = req.user;
  assertPerm(actor, 'manage_custom_roles');
  if (!isSiteAdmin(actor)) throw new HttpError(403, 'Only the owner and admins can reorder roles');
  const ids = req.body.ids;
  const current = allCustomRoles().map((r) => r.id);
  if (ids.length !== current.length || new Set(ids).size !== ids.length || ids.some((id) => !current.includes(id))) {
    throw new HttpError(400, 'ids: must list every role exactly once');
  }
  tx(() => {
    renumber(ids);
    audit(actor.id, 'role.update', 'custom_role', null, { order: ids });
  });
  invalidateCustomRoles();
  const holders = db.prepare('SELECT DISTINCT user_id FROM user_custom_roles').all().map((r) => r.user_id);
  refreshHolders(ioOf(req), holders);
  res.json({ roles: allCustomRoles().map((r) => serializeRole(r)) });
});

/** Shared checks for adding/removing a role on a person. Returns {target, role}. */
function assignTarget(req, roleId) {
  const actor = req.user;
  assertPerm(actor, 'assign_custom_roles');
  const uid = parseId(req.params.id);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) {
    if (!isOwner(actor)) throw new HttpError(403, 'You cannot change your own roles');
  } else if (!canActOn(actor, target, 'assign_custom_roles')) {
    throw new HttpError(403, 'You cannot act on this user');
  }
  const role = customRoleById(roleId);
  if (!role) throw new HttpError(404, 'Role not found');
  if (!isSiteAdmin(actor) && !(role.position < topCustomPosition(actor.id))) {
    throw new HttpError(403, 'You can only assign roles below your own highest role');
  }
  return { actor, target, role };
}
const userRolesPayload = (uid) => ({ customRoles: customRolesOf(uid).map((r) => ({ id: r.id, name: r.name, symbol: r.symbol, color: r.color })) });

router.post('/users/:id/custom-roles', validate(assignSchema), (req, res) => {
  const { actor, target, role } = assignTarget(req, req.body.roleId);
  assertHoldsAll(actor, grantable(role.permissions));
  const held = customRolesOf(target.id);
  if (held.some((r) => r.id === role.id)) return res.json(userRolesPayload(target.id));
  if (held.length >= CUSTOM_ROLE_CAPS.perUser) throw new HttpError(400, `A person can hold at most ${CUSTOM_ROLE_CAPS.perUser} custom roles`);
  tx(() => {
    db.prepare('INSERT OR IGNORE INTO user_custom_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
      .run(target.id, role.id, actor.id, now());
    audit(actor.id, 'user.custom_role_add', 'user', target.id, { roleId: role.id, name: role.name });
  });
  invalidateCustomRoles();
  refreshUser(ioOf(req), target.id);
  res.status(201).json(userRolesPayload(target.id));
});

router.delete('/users/:id/custom-roles/:roleId', (req, res) => {
  const { actor, target, role } = assignTarget(req, parseId(req.params.roleId));
  const info = tx(() => {
    const r = db.prepare('DELETE FROM user_custom_roles WHERE user_id = ? AND role_id = ?').run(target.id, role.id);
    if (r.changes) audit(actor.id, 'user.custom_role_remove', 'user', target.id, { roleId: role.id, name: role.name });
    return r;
  });
  if (info.changes) {
    invalidateCustomRoles();
    refreshUser(ioOf(req), target.id);
  }
  res.json(userRolesPayload(target.id));
});

export default router;
