import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, first } from '../db';
import { body, HttpError, online, requirePerm, type Ctx } from '../http';
import { canActOn } from '../permissions';
import { crCol } from '../custom-roles';
import { audit } from '../settings';
import { heldUserView, liftNameHold, resetName, setNameLock, scanNames } from '../name-holds';

// Port of server/src/routes/name-holds.js. Mounted inside the /api/admin router (requireAuth + requireStaff already ran).
//   GET  /name-holds                      review_flags  held accounts (real names: staff only)
//   POST /users/:id/name-hold/approve     review_flags  the name is fine: hold lifted, name flags dismissed
//   POST /users/:id/name-hold/reset       review_flags  neutral handle + display name, hold lifted
//   POST /users/:id/name-lock {locked}    lock_names    the user cannot change their own name while locked
//   POST /name-holds/scan {cursor}        owner only    checks the next 25 accounts; loop on nextCursor
const r = new Hono<AppEnv>();

async function target(c: Ctx, perm: string) {
  const id = Number(c.req.param('id'));
  const row = Number.isSafeInteger(id) && id > 0 ? await first<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id) : null;
  if (!row) throw new HttpError(404, 'User not found');
  const me = c.get('user');
  const owner = me.role === 'owner';
  if (!owner && !canActOn(me, row, perm, c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this user');
  if (row.id === me.id && !owner) throw new HttpError(403, 'You cannot act on this user');
  return row;
}
const fresh = async (c: Ctx, id: number) =>
  heldUserView(await first<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id), await online(c));

r.get('/name-holds', requirePerm('review_flags'), async (c) => {
  const rows = await all<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.name_held_at IS NOT NULL AND u.deleted_at IS NULL ORDER BY u.name_held_at DESC LIMIT 200`);
  const on = await online(c);
  return c.json({ users: rows.map((u) => heldUserView(u, on)) });
});

r.post('/users/:id/name-hold/approve', requirePerm('review_flags'), async (c) => {
  const u = await target(c, 'review_flags');
  if (u.name_held_at == null) throw new HttpError(400, 'This account is not on a name hold');
  await liftNameHold(c.env, u.id, 'approved', c.get('user').id);
  return c.json({ user: await fresh(c, u.id) });
});

r.post('/users/:id/name-hold/reset', requirePerm('review_flags'), async (c) => {
  const u = await target(c, 'review_flags');
  await resetName(c.env, u.id, c.get('user').id);
  return c.json({ user: await fresh(c, u.id) });
});

const lockSchema = z.strictObject({ locked: z.boolean() });
r.post('/users/:id/name-lock', requirePerm('lock_names'), async (c) => {
  const { locked } = await body(c, lockSchema);
  const u = await target(c, 'lock_names');
  await setNameLock(c.env, u.id, locked, c.get('user').id);
  return c.json({ user: await fresh(c, u.id) });
});

// Verified tick (owner only, any account incl. their own).
const verifySchema = z.strictObject({ verified: z.boolean() });
r.post('/users/:id/verify', async (c) => {
  const me = c.get('user');
  if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
  const { verified } = await body(c, verifySchema);
  const id = Number(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'User not found');
  const res = await c.env.DB.prepare('UPDATE users SET verified_at = ? WHERE id = ?').bind(verified ? Date.now() : null, id).run();
  if (!res.meta.changes) throw new HttpError(404, 'User not found');
  await audit(c.env, me.id, verified ? 'user.verified' : 'user.unverified', 'user', id, {});
  return c.json({ user: await fresh(c, id) });
});

const scanSchema = z.strictObject({ cursor: z.number().int().min(0).default(0) });
r.post('/name-holds/scan', async (c) => {
  if (c.get('user').role !== 'owner') throw new HttpError(403, 'Owner only');
  const { cursor } = await body(c, scanSchema);
  return c.json(await scanNames(c.env, cursor));
});

export default r;
