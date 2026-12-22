import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { ITEM_KINDS, itemOf, wornOf } from '../cosmetics.js';
import { assertCanPost, HttpError, isBlockedBetween, requireAuth, requireMember, validate } from '../middleware.js';
import { audit } from '../settings.js';
import { emitMessageToMembers, toMe, toPublicUser } from '../serialize.js';
import { emitToUser } from '../socket.js';
import {
  achievements, buyItem, GIFT_KINDS, giftInfo, giveGift, itemList, ownsItem, setWealthTag, buyColor, buyTheme, grantCredits, NAME_COLORS, ownsColor, EFFECT_PRICES, NEEDED, REWARD_INVITEE, REWARD_INVITER, buyEffect, inviterByCode, keepGift, ownsEffect, refCodeFor, settleReferrals,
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
      WHERE l.amount > 0 AND u.banned_at IS NULL AND l.kind NOT IN ('grant', 'sale') AND u.discoverable != 0 GROUP BY u.id ORDER BY earned DESC, MAX(l.created_at) LIMIT 10`).all()
      .map((u) => ({ user: toPublicUser(u), earned: u.earned })),
    effects: EFFECTS.map((id) => ({ id, price: EFFECT_PRICES[id], owned: owned.has(id) })),
    effect,
    colors: Object.entries(NAME_COLORS).map(([id, x]) => ({ id, ...x, owned: ledger.some((l) => l.kind === 'color' && l.ref === id) })),
    color: db.prepare('SELECT name_color FROM users WHERE id = ?').get(me)?.name_color ?? null,
    items: itemList(ledger), wearing: wornOf(db.prepare('SELECT cosmetics FROM users WHERE id = ?').get(me)?.cosmetics),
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

router.post('/api/referrals/item', requireAuth, validate(z.strictObject({ kind: z.enum(ITEM_KINDS), id: z.string().max(32).nullable(), buy: z.boolean().optional() })), (req, res) => {
  const me = req.user.id;
  const { kind, id, buy } = req.body;
  if (id && !itemOf(kind, id)) throw new HttpError(400, 'That is not in the shop');
  if (id && !ownsItem(me, kind, id)) {
    if (itemOf(kind, id).goal) throw new HttpError(403, 'That one is unlocked with a group goal');
    if (itemOf(kind, id).set) throw new HttpError(403, 'That one is unlocked by trading in a set of items');
    if (!buy) throw new HttpError(403, 'You do not own that yet');
    if (!buyItem(me, kind, id)) throw new HttpError(402, itemOf(kind, id).tier ? 'You do not have enough credits for that tag yet' : 'Not enough credits. Invite a friend to earn more.');
  }
  if (kind !== 'sound') db.prepare("UPDATE users SET cosmetics = json_patch(COALESCE(cosmetics, '{}'), ?) WHERE id = ?").run(JSON.stringify({ [kind]: id }), me);
  const user = toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(me));
  const io = req.app.get('io');
  if (io) emitToUser(io, me, 'account:updated', user);
  res.json({ user, ...overview(io, me) });
});

router.post('/api/referrals/gift', requireAuth, validate(z.strictObject({ conversationId: z.number().int().positive(), kind: z.enum(GIFT_KINDS), id: z.string().max(32) })), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const { conversationId, kind, id } = req.body;
  const gift = giftInfo(kind, id);
  if (!gift) throw new HttpError(400, 'That is not in the shop');
  assertCanPost(u);
  if (u.name_held_at != null) throw new HttpError(403, 'You can send gifts once your name is approved');
  requireMember(conversationId, u.id);
  const to = db.prepare("SELECT u.id, u.banned_at FROM conversation_members m JOIN users u ON u.id = m.user_id JOIN conversations c ON c.id = m.conversation_id AND c.type = 'dm' WHERE m.conversation_id = ? AND u.id != ?").get(conversationId, u.id);
  if (!to) throw new HttpError(400, 'Gifts go to someone you have a direct chat with');
  if (to.banned_at || isBlockedBetween(u.id, to.id)) throw new HttpError(403, 'You cannot send them a gift');
  const done = giveGift(u.id, to.id, kind, id);
  if (done === 'owned') throw new HttpError(409, 'They already have that one');
  if (done === 'poor') throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  const t = Date.now();
  const mid = Number(db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')").run(conversationId, u.id, `🎁 ${u.display_name} gave ${gift.label} as a gift`, t).lastInsertRowid);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, conversationId);
  const io = req.app.get('io');
  if (io) {
    emitMessageToMembers(io, conversationId, 'message:new', mid);
    emitToUser(io, to.id, 'referral:update', { kind: 'gift', name: u.display_name, item: gift.label, theme: kind === 'theme' });
  }
  res.json(overview(io, u.id));
});

// Owner: give credits, or take some back (worker: routes/admin-x.ts).
router.post('/api/admin/x/users/:id/credits', requireAuth, validate(z.strictObject({ amount: z.number().int().min(-1e10).max(1e10).refine((n) => n !== 0) })), (req, res) => {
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

router.post('/api/admin/x/users/:id/tag', requireAuth, validate(z.strictObject({ tag: z.string().max(8), on: z.boolean() })), (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'Owner only');
  const id = Number(req.params.id);
  const { tag, on } = req.body;
  if (!itemOf('tag', tag)) throw new HttpError(400, 'Unknown tag');
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw new HttpError(404, 'User not found');
  setWealthTag(id, tag, on);
  audit(req.user.id, on ? 'user.tag_on' : 'user.tag_off', 'user', id, { tag: itemOf('tag', tag).name });
  const io = req.app.get('io');
  if (io) emitToUser(io, id, 'account:updated', toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
  res.json({ ok: true });
});

router.post('/api/referrals/theme', requireAuth, validate(z.strictObject({ theme: z.string().max(32) })), (req, res) => {
  const ok = buyTheme(req.user.id, req.body.theme);
  if (ok === null) throw new HttpError(400, 'That theme is not for sale');
  if (!ok) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  res.json(overview(req.app.get('io'), req.user.id));
});

export default router;
