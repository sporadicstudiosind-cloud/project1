import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { requireAuth, validate } from '../middleware.js';
import { vapidConfig } from '../push.js';
import { b64uDecode } from '../webpush.js';

// Mounted at /api/push (auth required).
const router = Router();
router.use(requireAuth);

const MAX_SUBS = 10;
const b64u = (min, max) => z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+={0,2}$/, 'must be base64url');
const subscribeSchema = z.object({
  endpoint: z.string().max(1000).refine((u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } }, 'endpoint must be an https URL'),
  keys: z.object({ p256dh: b64u(80, 100), auth: b64u(16, 32) }),
  previews: z.boolean().optional(),
});
const unsubscribeSchema = z.object({ endpoint: z.string().min(1).max(1000) });

router.get('/key', (req, res) => {
  const v = vapidConfig(`${req.protocol}://${req.get('host')}`);
  res.json({ enabled: !!v, publicKey: v ? v.publicKey : '' });
});

router.post('/subscribe', validate(subscribeSchema), (req, res) => {
  const { endpoint, keys, previews } = req.body;
  if (b64uDecode(keys.p256dh).length !== 65) return res.status(400).json({ error: 'keys.p256dh: invalid key' });
  const me = req.user.id;
  const t = now();
  // An endpoint belongs to one browser profile: re-subscribing (even after a sign-in switch) moves it to this user.
  db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, previews, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      previews = excluded.previews, last_used_at = excluded.last_used_at`)
    .run(me, endpoint, keys.p256dh, keys.auth, previews === false ? 0 : 1, t, t);
  db.prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND id NOT IN
    (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT ?)`).run(me, me, MAX_SUBS);
  res.json({ ok: true });
});

router.delete('/subscribe', validate(unsubscribeSchema), (req, res) => {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(req.body.endpoint, req.user.id);
  res.json({ ok: true });
});

export default router;
