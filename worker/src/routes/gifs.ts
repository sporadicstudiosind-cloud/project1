import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, requireAuth, query, type Ctx } from '../http';
import { gifConfig, searchGifs, trendingGifs, takeGifRequest, GIF_QUERY_MAX, GifUnavailableError } from '../gifs';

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

export default r;
