import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { run } from '../db';
import { body, requireAuth } from '../http';
import { vapidConfig } from '../push';
import { b64uDecode } from '../webpush';

// Mounted at /api/push (auth required). Mirrors server/src/routes/push.js.
const r = new Hono<AppEnv>();
r.use(requireAuth);

const MAX_SUBS = 10;
const b64u = (min: number, max: number) => z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+={0,2}$/, 'must be base64url');
const subscribeSchema = z.object({
  endpoint: z.string().max(1000).refine((u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } }, 'endpoint must be an https URL'),
  keys: z.object({ p256dh: b64u(80, 100), auth: b64u(16, 32) }),
  previews: z.boolean().optional(),
});
const unsubscribeSchema = z.object({ endpoint: z.string().min(1).max(1000) });

r.get('/key', (c) => {
  const v = vapidConfig(c.env, new URL(c.req.url).origin);
  return c.json({ enabled: !!v, publicKey: v ? v.publicKey : '' });
});

r.post('/subscribe', async (c) => {
  const { endpoint, keys, previews } = await body(c, subscribeSchema);
  if (b64uDecode(keys.p256dh).length !== 65) return c.json({ error: 'keys.p256dh: invalid key' }, 400);
  const me = c.get('user').id;
  const t = Date.now();
  await run(c.env.DB, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, previews, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      previews = excluded.previews, last_used_at = excluded.last_used_at`,
    me, endpoint, keys.p256dh, keys.auth, previews === false ? 0 : 1, t, t);
  await run(c.env.DB, `DELETE FROM push_subscriptions WHERE user_id = ? AND id NOT IN
    (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT ?)`, me, me, MAX_SUBS);
  return c.json({ ok: true });
});

r.delete('/subscribe', async (c) => {
  const { endpoint } = await body(c, unsubscribeSchema);
  await run(c.env.DB, 'DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', endpoint, c.get('user').id);
  return c.json({ ok: true });
});

export default r;
