import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { HttpError, requireAuth, validate } from '../middleware.js';
import { audit } from '../settings.js';
import { toMe, toPublicUser } from '../serialize.js';
import { emitToUser } from '../socket.js';
import {
  achievements, buyColor, buyTheme, grantCredits, NAME_COLORS, ownsColor, EFFECT_PRICES, NEEDED, REWARD_INVITEE, REWARD_INVITER, buyEffect, inviterByCode, keepGift, ownsEffect, refCodeFor, settleReferrals,
} from '../referrals.js';

// Member invites + credits. Mirrored in worker/src/routes/referrals.ts.
const router = Router();
const EFFECTS = Object.keys(EFFECT_PRICES);
const effectOf = (id) => db.prepare('SELECT pfp_effect FROM users WHERE id = ?').get(id)?.pfp_effect ?? null;

function overview(io, me) {
  settleReferrals(io, me);
  const { ledger, earned, list } = achievements(me);
  const owned = new Set(ledger.filter((l) => l.kind === 'effect').map((l) => l.ref));
  const effect = effectOf(me);
  if (effect) owned.add(effect);
  const by = db.prepare('SELECT u.* FROM referrals r JOIN users u ON u.id = r.inviter_id WHERE r.invitee_id = ? AND u.banned_at IS NULL').get(me);
  return {
    code: refCodeFor(me), credits: ledger.reduce((n, l) => n + l.amount, 0),
    rewards: { inviter: REWARD_INVITER, invitee: REWARD_INVITEE, messages: NEEDED },
    friends: db.prepare(`SELECT u.*, r.eligible AS ref_eligible, r.rewarded_at AS ref_rewarded, r.created_at AS ref_at
      FROM referrals r JOIN users u ON u.id = r.invitee_id WHERE r.inviter_id = ? ORDER BY r.created_at DESC LIMIT 50`).all(me)
      .map((u) => ({ user: toPublicUser(u), status: u.ref_rewarded ? 'rewarded' : u.ref_eligible ? 'pending' : 'same_device', joinedAt: u.ref_at })),
    invitedBy: by ? toPublicUser(by) : null,
    earned, achievements: list,
    top: db.prepare(`SELECT u.*, SUM(l.amount) AS earned FROM credit_ledger l JOIN users u ON u.id = l.user_id
      WHERE l.amount > 0 AND u.banned_at IS NULL AND l.kind != 'grant' AND u.discoverable != 0 GROUP BY u.id ORDER BY earned DESC, MAX(l.created_at) LIMIT 10`).all()
      .map((u) => ({ user: toPublicUser(u), earned: u.earned })),
    effects: EFFECTS.map((id) => ({ id, price: EFFECT_PRICES[id], owned: owned.has(id) })),
    effect,
    colors: Object.entries(NAME_COLORS).map(([id, x]) => ({ id, ...x, owned: ledger.some((l) => l.kind === 'color' && l.ref === id) })),
    color: db.prepare('SELECT name_color FROM users WHERE id = ?').get(me)?.name_color ?? null,
  };
}

router.get('/api/referrals', requireAuth, (req, res) => res.json(overview(req.app.get('io'), req.user.id)));

router.get('/api/referrals/code/:code', (req, res) => {
  const row = inviterByCode(req.params.code.toLowerCase());
  const u = row ? toPublicUser(row) : null;
  res.json({ inviter: u ? { displayName: u.displayName, avatarUrl: u.avatarUrl, avatarColor: u.avatarColor } : null });
});

router.post('/api/referrals/effect', requireAuth, validate(z.strictObject({ effect: z.enum(EFFECTS).nullable(), buy: z.boolean().optional() })), (req, res) => {
  const me = req.user.id;
  const { effect, buy } = req.body;
  const cur = effectOf(me);
  if (cur && cur !== effect) keepGift(me, cur);
  if (effect && effect !== cur && !ownsEffect(me, effect)) {
    if (!buy) throw new HttpError(403, 'You do not own that effect yet');
    if (!buyEffect(me, effect)) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  }
  db.prepare('UPDATE users SET pfp_effect = ? WHERE id = ?').run(effect, me);
  const user = toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(me));
  const io = req.app.get('io');
  if (io) emitToUser(io, me, 'account:updated', user);
  res.json({ user, ...overview(io, me) });
});

router.post('/api/referrals/color', requireAuth, validate(z.strictObject({ color: z.enum(Object.keys(NAME_COLORS)).nullable(), buy: z.boolean().optional() })), (req, res) => {
  const me = req.user.id;
  const { color, buy } = req.body;
  if (color && !ownsColor(me, color)) {
    if (!buy) throw new HttpError(403, 'You do not own that colour yet');
    if (!buyColor(me, color)) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  }
  db.prepare('UPDATE users SET name_color = ? WHERE id = ?').run(color ? NAME_COLORS[color].hex : null, me);
  const user = toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(me));
  const io = req.app.get('io');
  if (io) emitToUser(io, me, 'account:updated', user);
  res.json({ user, ...overview(io, me) });
});

// Owner: give credits, or take some back (worker: routes/admin-x.ts).
router.post('/api/admin/x/users/:id/credits', requireAuth, validate(z.strictObject({ amount: z.number().int().min(-10000).max(10000).refine((n) => n !== 0) })), (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'Owner only');
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw new HttpError(404, 'User not found');
  const credits = grantCredits(id, req.body.amount);
  if (credits === null) throw new HttpError(400, 'They do not have that many credits');
  audit(req.user.id, 'user.credits', 'user', id, { amount: req.body.amount });
  const io = req.app.get('io');
  if (io && req.body.amount > 0) emitToUser(io, id, 'referral:update', { kind: 'grant', name: '', credits: req.body.amount });
  res.json({ credits });
});

router.post('/api/referrals/theme', requireAuth, validate(z.strictObject({ theme: z.string().max(32) })), (req, res) => {
  const ok = buyTheme(req.user.id, req.body.theme);
  if (ok === null) throw new HttpError(400, 'That theme is not for sale');
  if (!ok) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  res.json(overview(req.app.get('io'), req.user.id));
});

export default router;
