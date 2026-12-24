import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, first, run } from '../db';
import { cached } from '../kv-cache';
import { assertCanPost, HttpError, body, isBlockedBetween, later, online, requireAuth, requireMember, type Ctx } from '../http';
import { permissionsFor } from '../settings';
import { serializeMessageForViewers, toMe, toPublicUser } from '../serialize';
import { ITEM_KINDS, itemOf, wornOf } from '../cosmetics';
import { emitToUser, emitToUsers } from '../hub';
import { crCol } from '../custom-roles';
import {
  achievements, buyItem, GIFT_KINDS, giftInfo, giveGift, itemList, ownsItem, buyColor, buyTheme, NAME_COLORS, ownsColor, EFFECT_PRICES, NEEDED, REWARD_INVITEE, REWARD_INVITER, buyEffect, inviterByCode, keepGift, ownsEffect, refCodeFor, settleReferrals, type Effect,
} from '../referrals';

// Member invites + credits. Port of server/src/routes/referrals.js.
const r = new Hono<AppEnv>();
const EFFECTS = Object.keys(EFFECT_PRICES) as [Effect, ...Effect[]];

/** The ranking adds up everyone's ledger, so who is on it is kept for 10 minutes; names and pictures are always fresh. */
async function topEarners(db: D1Database) {
  const ranks = await cached(db, 'credits:top', 10 * 60_000, () => all<{ id: number; earned: number }>(db, `SELECT u.id, SUM(l.amount) AS earned FROM credit_ledger l JOIN users u ON u.id = l.user_id
    WHERE l.amount > 0 AND u.banned_at IS NULL AND u.deleted_at IS NULL AND l.kind NOT IN ('grant', 'sale') AND u.discoverable != 0 GROUP BY u.id ORDER BY earned DESC, MAX(l.created_at) LIMIT 10`));
  if (!ranks.length) return [];
  const users = new Map((await all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?)) AND u.banned_at IS NULL AND u.deleted_at IS NULL AND u.discoverable != 0`, JSON.stringify(ranks.map((x) => x.id)))).map((u) => [u.id, u]));
  return ranks.filter((x) => users.has(x.id)).map((x) => ({ ...users.get(x.id), earned: x.earned }));
}

async function overview(c: Ctx, me: number) {
  const db = c.env.DB;
  await settleReferrals(c.env, me);
  const { ledger, earned, list } = await achievements(c.env, me);
  const [code, friends, by, top, cur, on] = await Promise.all([
    refCodeFor(c.env, me),
    all<any>(db, `SELECT u.*, ${crCol('u')}, r.eligible AS ref_eligible, r.rewarded_at AS ref_rewarded, r.created_at AS ref_at
      FROM referrals r JOIN users u ON u.id = r.invitee_id WHERE r.inviter_id = ? ORDER BY r.created_at DESC LIMIT 50`, me),
    first<any>(db, `SELECT u.*, ${crCol('u')} FROM referrals r JOIN users u ON u.id = r.inviter_id WHERE r.invitee_id = ? AND u.banned_at IS NULL AND u.deleted_at IS NULL`, me),
    topEarners(db),
    first<{ pfp_effect: string | null; name_color: string | null; cosmetics: string | null }>(db, 'SELECT pfp_effect, name_color, cosmetics FROM users WHERE id = ?', me),
    online(c),
  ]);
  const owned = new Set(ledger.filter((l) => l.kind === 'effect').map((l) => l.ref));
  if (cur?.pfp_effect) owned.add(cur.pfp_effect);
  return {
    code, credits: ledger.reduce((n, l) => n + l.amount, 0),
    rewards: { inviter: REWARD_INVITER, invitee: REWARD_INVITEE, messages: NEEDED },
    friends: friends.map((u) => ({ user: toPublicUser(u, on), status: u.ref_rewarded ? 'rewarded' : u.ref_eligible ? 'pending' : 'same_device', joinedAt: u.ref_at })),
    invitedBy: by ? toPublicUser(by, on) : null,
    earned, achievements: list,
    top: top.map((u) => ({ user: toPublicUser(u, on), earned: u.earned })),
    effects: EFFECTS.map((id) => ({ id, price: EFFECT_PRICES[id], owned: owned.has(id) })),
    effect: cur?.pfp_effect ?? null,
    colors: Object.entries(NAME_COLORS).map(([id, x]) => ({ id, ...x, owned: ledger.some((l) => l.kind === 'color' && l.ref === id) })),
    color: cur?.name_color ?? null,
    items: itemList(ledger), wearing: wornOf(cur?.cosmetics),
  };
}

r.get('/api/referrals', requireAuth, async (c) => c.json(await overview(c, c.get('user').id)));

// Public (the sign-up page shows who sent the link): name and picture only.
r.get('/api/referrals/code/:code', async (c) => {
  const u = toPublicUser(await inviterByCode(c.env.DB, c.req.param('code').toLowerCase()));
  return c.json({ inviter: u ? { displayName: u.displayName, avatarUrl: u.avatarUrl, avatarColor: u.avatarColor } : null });
});

// Wear an effect (null = none). {buy: true} spends credits when it is not owned yet.
r.post('/api/referrals/effect', requireAuth, async (c) => {
  const me = c.get('user').id;
  const { effect, buy } = await body(c, z.strictObject({ effect: z.enum(EFFECTS).nullable(), buy: z.boolean().optional() }));
  const cur = (await first<{ pfp_effect: string | null }>(c.env.DB, 'SELECT pfp_effect FROM users WHERE id = ?', me))?.pfp_effect ?? null;
  if (cur && cur !== effect) await keepGift(c.env, me, cur);
  if (effect && effect !== cur && !(await ownsEffect(c.env, me, effect))) {
    if (!buy) throw new HttpError(403, 'You do not own that effect yet');
    if (!(await buyEffect(c.env, me, effect))) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  }
  await run(c.env.DB, 'UPDATE users SET pfp_effect = ? WHERE id = ?', effect, me);
  const [u, on] = await Promise.all([first<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, me), online(c)]);
  const user = toMe(u, on, await permissionsFor(c.env, u));
  later(c, emitToUser(c.env, me, 'account:updated', user));
  return c.json({ user, ...(await overview(c, me)) });
});

// Name colour, same rules as effects.
r.post('/api/referrals/color', requireAuth, async (c) => {
  const me = c.get('user').id;
  const { color, buy } = await body(c, z.strictObject({ color: z.enum(Object.keys(NAME_COLORS) as [string, ...string[]]).nullable(), buy: z.boolean().optional() }));
  if (color && !(await ownsColor(c.env, me, color))) {
    if (!buy) throw new HttpError(403, 'You do not own that colour yet');
    if (!(await buyColor(c.env, me, color))) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  }
  await run(c.env.DB, 'UPDATE users SET name_color = ? WHERE id = ?', color ? NAME_COLORS[color].hex : null, me);
  const [u, on] = await Promise.all([first<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, me), online(c)]);
  const user = toMe(u, on, await permissionsFor(c.env, u));
  later(c, emitToUser(c.env, me, 'account:updated', user));
  return c.json({ user, ...(await overview(c, me)) });
});

// Titles, bubble colours, send animations and sounds. id null = take it off. Sounds are only bought here.
r.post('/api/referrals/item', requireAuth, async (c) => {
  const me = c.get('user').id;
  const { kind, id, buy } = await body(c, z.strictObject({ kind: z.enum(ITEM_KINDS), id: z.string().max(32).nullable(), buy: z.boolean().optional() }));
  if (id && !itemOf(kind, id)) throw new HttpError(400, 'That is not in the shop');
  if (id && !(await ownsItem(c.env, me, kind, id))) {
    if (itemOf(kind, id)!.goal) throw new HttpError(403, 'That one is unlocked with a group goal');
    if (itemOf(kind, id)!.set) throw new HttpError(403, 'That one is unlocked by trading in a set of items');
    if (!buy) throw new HttpError(403, 'You do not own that yet');
    if (!(await buyItem(c.env, me, kind, id))) throw new HttpError(402, itemOf(kind, id)!.tier ? 'You do not have enough credits for that tag yet' : 'Not enough credits. Invite a friend to earn more.');
  }
  if (kind !== 'sound') await run(c.env.DB, "UPDATE users SET cosmetics = json_patch(COALESCE(cosmetics, '{}'), ?) WHERE id = ?", JSON.stringify({ [kind]: id }), me);
  const [u, on] = await Promise.all([first<any>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, me), online(c)]);
  const user = toMe(u, on, await permissionsFor(c.env, u));
  later(c, emitToUser(c.env, me, 'account:updated', user));
  return c.json({ user, ...(await overview(c, me)) });
});

// Buys something for the other person in a DM. Only in a DM, so gifts cannot be used to reach strangers or people who blocked you.
r.post('/api/referrals/gift', requireAuth, async (c) => {
  const u = c.get('user');
  const { conversationId, kind, id } = await body(c, z.strictObject({ conversationId: z.number().int().positive(), kind: z.enum(GIFT_KINDS), id: z.string().max(32) }));
  const gift = giftInfo(kind, id);
  if (!gift) throw new HttpError(400, 'That is not in the shop');
  assertCanPost(u);
  if (u.name_held_at != null) throw new HttpError(403, 'You can send gifts once your name is approved');
  const { conv } = await requireMember(c, conversationId);
  const to = await first<{ id: number; banned_at: number | null }>(c.env.DB, 'SELECT u.id, u.banned_at FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND u.id != ?', conversationId, u.id);
  if (conv.type !== 'dm' || !to) throw new HttpError(400, 'Gifts go to someone you have a direct chat with');
  if (to.banned_at || (await isBlockedBetween(c, u.id, to.id))) throw new HttpError(403, 'You cannot send them a gift');
  const done = await giveGift(c.env, u.id, to.id, kind, id);
  if (done === 'owned') throw new HttpError(409, 'They already have that one');
  if (done === 'poor') throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  const t = Date.now();
  await run(c.env.DB, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')", conversationId, u.id, `🎁 ${u.display_name} gave ${gift.label} as a gift`, t);
  await run(c.env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, conversationId);
  later(c, (async () => {
    const row = await first<any>(c.env.DB, "SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = 'system' ORDER BY id DESC LIMIT 1", conversationId, u.id);
    const viewers = await all<any>(c.env.DB, 'SELECT u.id, u.role FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ?', conversationId);
    if (row) await emitToUsers(c.env, viewers.map((v) => v.id), 'message:new', null, await serializeMessageForViewers(c.env, row, viewers, await online(c)));
    await emitToUser(c.env, to.id, 'referral:update', { kind: 'gift', name: u.display_name, item: gift.label, theme: kind === 'theme' });
  })());
  return c.json(await overview(c, u.id));
});

// Unlocks a theme for good (earned themes can be bought early). Wearing it is the normal PATCH /api/users/me.
r.post('/api/referrals/theme', requireAuth, async (c) => {
  const me = c.get('user').id;
  const { theme } = await body(c, z.strictObject({ theme: z.string().max(32) }));
  const ok = await buyTheme(c.env, me, theme);
  if (ok === null) throw new HttpError(400, 'That theme is not for sale');
  if (!ok) throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  return c.json(await overview(c, me));
});

export default r;
