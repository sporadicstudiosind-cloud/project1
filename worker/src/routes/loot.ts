import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { assertCanPost, body, HttpError, later, requireAuth, type Ctx } from '../http';
import { emitToUser } from '../hub';
import { buyLoot, claimLoot, lootName, lootState, sellLoot, SETS, tradeSet } from '../loot';

// Items: daily finds, market, sets. Mirrored in server/src/routes/loot.js.
const r = new Hono<AppEnv>();
const id = z.number().int().positive();
const state = async (c: Ctx, extra = {}) => c.json({ ...(await lootState(c.env, c.get('user').id)), ...extra });

r.get('/api/loot', requireAuth, (c) => state(c));
r.post('/api/loot/claim', requireAuth, async (c) => state(c, { found: await claimLoot(c.env, c.get('user').id) }));
r.post('/api/loot/sell', requireAuth, async (c) => {
  const u = c.get('user');
  const x = await body(c, z.strictObject({ id, price: z.number().int().min(2).max(1_000_000).nullable() }));
  if (x.price !== null) {
    assertCanPost(u);
    if (u.name_held_at != null) throw new HttpError(403, 'You can sell once your name is approved');
  }
  const done = await sellLoot(c.env, u.id, x.id, x.price);
  if (done === 'gone') throw new HttpError(404, 'You do not have that item any more');
  if (done === 'price') throw new HttpError(400, 'That price is over the limit for this item');
  if (done === 'many') throw new HttpError(400, 'You already have 20 items for sale');
  return state(c);
});
r.post('/api/loot/buy', requireAuth, async (c) => {
  const u = c.get('user');
  const x = await body(c, z.strictObject({ id, price: id }));
  const done = await buyLoot(c.env, u.id, x.id, x.price);
  if (done === 'gone') throw new HttpError(409, 'Someone else got it, or the price changed');
  if (done === 'poor') throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  later(c, emitToUser(c.env, done.seller, 'referral:update', { kind: 'sale', name: u.display_name, credits: done.net, item: lootName(done.item) }));
  return state(c);
});
r.post('/api/loot/set', requireAuth, async (c) => {
  const x = await body(c, z.strictObject({ set: z.enum(Object.keys(SETS) as [string, ...string[]]) }));
  if (!(await tradeSet(c.env, c.get('user').id, x.set))) throw new HttpError(409, 'You need one of each, and none of them for sale');
  return state(c);
});
export default r;
