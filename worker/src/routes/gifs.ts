import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, requireAuth, query, type Ctx } from '../http';
import { GIF_URL_RE, gifConfig, searchGifs, trendingGifs, takeGifRequest, GIF_QUERY_MAX, GifUnavailableError } from '../gifs';

// Full /api/gifs paths (mounted at the app root, like the feature routes).
const r = new Hono<AppEnv>();

const LOCALE = z.string().regex(/^[a-zA-Z]{2}$/, 'locale must be 2 letters').transform((s) => s.toLowerCase());
const searchQuery = z.object({
  q: z.string().trim().max(GIF_QUERY_MAX, `q must be at most ${GIF_QUERY_MAX} characters`).default(''),
  page: z.coerce.number().int().min(1).max(50).default(1),
  locale: LOCALE.optional(),
});
const trendingQuery = z.object({
  page: z.coerce.number().int().min(1).max(50).default(1),
  locale: LOCALE.optional(),
});

/** Runs a KLIPY call. The generic error handler masks 5xx messages, so the 502 is written here. */
async function respond(c: Ctx, fn: () => Promise<unknown>) {
  try {
    return c.json(await fn());
  } catch (err) {
    if (err instanceof GifUnavailableError) return c.json({ error: 'GIF search is unavailable right now' }, 502);
    throw err;
  }
}

r.get('/api/gifs/search', requireAuth, async (c) => {
  const user = c.get('user');
  const p = query(c, searchQuery);
  const cfg = await gifConfig(c.env);
  if (!cfg.enabled) throw new HttpError(404, 'GIFs are not enabled');
  if (!takeGifRequest(user.id)) throw new HttpError(429, 'Too many GIF requests, slow down');
  return respond(c, () => searchGifs(c.env, cfg, { q: p.q, page: p.page, locale: p.locale, userId: user.id }));
});

r.get('/api/gifs/trending', requireAuth, async (c) => {
  const user = c.get('user');
  const p = query(c, trendingQuery);
  const cfg = await gifConfig(c.env);
  if (!cfg.enabled) throw new HttpError(404, 'GIFs are not enabled');
  if (!takeGifRequest(user.id)) throw new HttpError(429, 'Too many GIF requests, slow down');
  return respond(c, () => trendingGifs(c.env, cfg, { page: p.page, locale: p.locale, userId: user.id }));
});

/**
 * Same-origin GIF fallback: school web filters (e.g. on Chromebooks) often block or stall static.klipy.com while
 * allowing this site. Only KLIPY-hosted .gif/.webp URLs are fetched; nothing is stored. Signed-in users only.
 */
const MEDIA_MAX_BYTES = 15 * 1024 * 1024;
r.get('/api/gifs/media', requireAuth, async (c) => {
  const u = c.req.query('u') ?? '';
  if (!GIF_URL_RE.test(u)) throw new HttpError(400, 'Not a KLIPY GIF URL');
  let up: Response;
  try {
    up = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(10_000), cf: { cacheEverything: true, cacheTtl: 86_400 } } as RequestInit);
  } catch {
    return c.json({ error: 'GIF could not be loaded' }, 502);
  }
  const type = (up.headers.get('content-type') ?? '').split(';')[0].trim();
  const len = Number(up.headers.get('content-length') ?? 0);
  if (!up.ok || !up.body || !/^image\/(gif|webp)$/.test(type) || len > MEDIA_MAX_BYTES) {
    return c.json({ error: 'GIF could not be loaded' }, 502);
  }
  return new Response(up.body, {
    headers: {
      'content-type': type,
      'cache-control': 'private, max-age=604800, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    },
  });
});

export default r;
