import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, first, run } from '../db';
import { HttpError, body, later, online, requireAuth, type Ctx } from '../http';
import { permissionsFor } from '../settings';
import { toMe, toPublicUser } from '../serialize';
import { emitToUser } from '../hub';
import { crCol } from '../custom-roles';
import {
  achievements, buyColor, buyTheme, NAME_COLORS, ownsColor, EFFECT_PRICES, NEEDED, REWARD_INVITEE, REWARD_INVITER, buyEffect, inviterByCode, keepGift, ownsEffect, refCodeFor, settleReferrals, type Effect,
} from '../referrals';

// Member invites + credits. Port of server/src/routes/referrals.js.
const r = new Hono<AppEnv>();
const EFFECTS = Object.keys(EFFECT_PRICES) as [Effect, ...Effect[]];

async function overview(c: Ctx, me: number) {
  const db = c.env.DB;
  await settleReferrals(c.env, me);
  const { ledger, earned, list } = await achievements(c.env, me);
  const [code, friends, by, top, cur, on] = await Promise.all([
    refCodeFor(c.env, me),
    all<any>(db, `SELECT u.*, ${crCol('u')}, r.eligible AS ref_eligible, r.rewarded_at AS ref_rewarded, r.created_at AS ref_at
      FROM referrals r JOIN users u ON u.id = r.invitee_id WHERE r.inviter_id = ? ORDER BY r.created_at DESC LIMIT 50`, me),
    first<any>(db, `SELECT u.*, ${crCol('u')} FROM referrals r JOIN users u ON u.id = r.inviter_id WHERE r.invitee_id = ? AND u.banned_at IS NULL`, me),
    all<any>(db, `SELECT u.*, ${crCol('u')}, SUM(l.amount) AS earned FROM credit_ledger l JOIN users u ON u.id = l.user_id
      WHERE l.amount > 0 AND u.banned_at IS NULL AND l.kind != 'grant' AND u.discoverable != 0 GROUP BY u.id ORDER BY earned DESC, MAX(l.created_at) LIMIT 10`),
    first<{ pfp_effect: string | null; name_color: string | null }>(db, 'SELECT pfp_effect, name_color FROM users WHERE id = ?', me),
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
