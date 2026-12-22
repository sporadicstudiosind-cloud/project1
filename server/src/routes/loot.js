import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { assertCanPost, HttpError, requireAuth, validate } from '../middleware.js';
import { emitToUser } from '../socket.js';
import { buyLoot, claimLoot, lootName, lootState, sellLoot, SETS, tradeSet } from '../loot.js';

// Items: daily finds, market, sets. Mirrored in worker/src/routes/loot.ts.
const router = Router();
const id = z.number().int().positive();

router.get('/api/loot', requireAuth, (req, res) => res.json(lootState(req.user.id)));
router.post('/api/loot/claim', requireAuth, (req, res) => { const found = claimLoot(req.user.id); res.json({ ...lootState(req.user.id), found }); });
router.post('/api/loot/sell', requireAuth, validate(z.strictObject({ id, price: z.number().int().min(2).max(1_000_000).nullable() })), (req, res) => {
  if (req.body.price !== null) {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    assertCanPost(u);
    if (u.name_held_at != null) throw new HttpError(403, 'You can sell once your name is approved');
  }
  const done = sellLoot(req.user.id, req.body.id, req.body.price);
  if (done === 'gone') throw new HttpError(404, 'You do not have that item any more');
  if (done === 'price') throw new HttpError(400, 'That price is over the limit for this item');
  if (done === 'many') throw new HttpError(400, 'You already have 20 items for sale');
  res.json(lootState(req.user.id));
});
router.post('/api/loot/buy', requireAuth, validate(z.strictObject({ id, price: id })), (req, res) => {
  const done = buyLoot(req.user.id, req.body.id, req.body.price);
  if (done === 'gone') throw new HttpError(409, 'Someone else got it, or the price changed');
  if (done === 'poor') throw new HttpError(402, 'Not enough credits. Invite a friend to earn more.');
  const io = req.app.get('io');
  const name = db.prepare('SELECT display_name FROM users WHERE id = ?').get(req.user.id).display_name;
  if (io) emitToUser(io, done.seller, 'referral:update', { kind: 'sale', name, credits: req.body.price, item: lootName(done.item) });
  res.json(lootState(req.user.id));
});
router.post('/api/loot/set', requireAuth, validate(z.strictObject({ set: z.enum(Object.keys(SETS)) })), (req, res) => {
  if (!tradeSet(req.user.id, req.body.set)) throw new HttpError(409, 'You need one of each, and none of them for sale');
  res.json(lootState(req.user.id));
});
export default router;
