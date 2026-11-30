import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requirePerm, validate, HttpError } from '../middleware.js';
import { canActOn, isOwner } from '../permissions.js';
import { heldUserView, liftNameHold, resetName, setNameLock, scanNames } from '../name-holds.js';

// Name holds and name locks (staff). Mounted inside the /api/admin router (requireAuth + requireStaff already ran).
// Mirrored in worker/src/routes/admin.ts ("name holds"). See name-holds.js.
//   GET  /name-holds                      review_flags  held accounts (real names: staff only)
//   POST /users/:id/name-hold/approve     review_flags  the name is fine: hold lifted, name flags dismissed
//   POST /users/:id/name-hold/reset       review_flags  neutral handle + display name, hold lifted
//   POST /users/:id/name-lock {locked}    lock_names    the user cannot change their own name while locked
//   POST /name-holds/scan {cursor}        owner only    checks the next 25 accounts; loop on nextCursor
const router = Router();
const ioOf = (req) => req.app.get('io');

function target(req, perm) {
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
  const row = Number.isSafeInteger(id) ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : undefined;
  if (!row) throw new HttpError(404, 'User not found');
  if (!isOwner(req.user) && !canActOn(req.user, row, perm)) throw new HttpError(403, 'You cannot act on this user');
  if (row.id === req.user.id && !isOwner(req.user)) throw new HttpError(403, 'You cannot act on this user');
  return row;
}
const fresh = (id) => heldUserView(db.prepare('SELECT * FROM users WHERE id = ?').get(id));

router.get('/name-holds', requirePerm('review_flags'), (_req, res) => {
  const rows = db.prepare('SELECT * FROM users WHERE name_held_at IS NOT NULL ORDER BY name_held_at DESC LIMIT 200').all();
  res.json({ users: rows.map(heldUserView) });
});

router.post('/users/:id/name-hold/approve', requirePerm('review_flags'), (req, res) => {
  const u = target(req, 'review_flags');
  if (u.name_held_at == null) throw new HttpError(400, 'This account is not on a name hold');
  liftNameHold(ioOf(req), u.id, 'approved', req.user.id);
  res.json({ user: fresh(u.id) });
});

router.post('/users/:id/name-hold/reset', requirePerm('review_flags'), (req, res) => {
  const u = target(req, 'review_flags');
  resetName(ioOf(req), u.id, req.user.id);
  res.json({ user: fresh(u.id) });
});

const lockSchema = z.strictObject({ locked: z.boolean() });
router.post('/users/:id/name-lock', requirePerm('lock_names'), validate(lockSchema), (req, res) => {
  const u = target(req, 'lock_names');
  setNameLock(ioOf(req), u.id, req.body.locked, req.user.id);
  res.json({ user: fresh(u.id) });
});

const scanSchema = z.strictObject({ cursor: z.number().int().min(0).default(0) });
router.post('/name-holds/scan', validate(scanSchema), async (req, res) => {
  if (!isOwner(req.user)) throw new HttpError(403, 'Owner only');
  res.json(await scanNames(ioOf(req), req.body.cursor));
});

export default router;
