import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, validate, HttpError } from '../middleware.js';
import {
  GIF_URL_RE, gifsEnabled, searchGifs, trendingGifs, takeGifRequest, GIF_QUERY_MAX, GifUnavailableError,
} from '../gifs.js';

// Mounted at the app root (full /api/gifs paths). Auth is applied per route.
const router = Router();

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

/** Shared gate: feature on, then the per-user budget. */
function guard(req) {
  if (!gifsEnabled()) throw new HttpError(404, 'GIFs are not enabled');
  if (!takeGifRequest(req.user.id)) throw new HttpError(429, 'Too many GIF requests, slow down');
}

// The generic error handler masks 5xx messages, so the 502 is written here with its own message.
async function respond(res, fn) {
  try {
    res.json(await fn());
  } catch (err) {
    if (err instanceof GifUnavailableError) {
      res.status(502).json({ error: 'GIF search is unavailable right now' });
      return;
    }
    throw err;
  }
}

// GET /api/gifs/search?q=&page=&locale= -> {items: Gif[], hasNext}. Empty q returns trending.
router.get('/api/gifs/search', requireAuth, validate(searchQuery, 'query'), (req, res, next) => {
  try {
    guard(req);
  } catch (err) { return next(err); }
  const { q, page, locale } = req.query;
  return respond(res, () => searchGifs({ q, page, locale, userId: req.user.id })).catch(next);
});

// GET /api/gifs/trending?page=&locale= -> {items: Gif[], hasNext}
router.get('/api/gifs/trending', requireAuth, validate(trendingQuery, 'query'), (req, res, next) => {
  try {
    guard(req);
  } catch (err) { return next(err); }
  const { page, locale } = req.query;
  return respond(res, () => trendingGifs({ page, locale, userId: req.user.id })).catch(next);
});

// Same-origin GIF fallback (mirrors worker/src/routes/gifs.ts): for networks whose filter blocks static.klipy.com.
const MEDIA_MAX_BYTES = 15 * 1024 * 1024;
router.get('/api/gifs/media', requireAuth, async (req, res) => {
  const u = typeof req.query.u === 'string' ? req.query.u : '';
  if (!GIF_URL_RE.test(u)) throw new HttpError(400, 'Not a KLIPY GIF URL');
  let up;
  try {
    up = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  } catch {
    return res.status(502).json({ error: 'GIF could not be loaded' });
  }
  const type = (up.headers.get('content-type') ?? '').split(';')[0].trim();
  const len = Number(up.headers.get('content-length') ?? 0);
  if (!up.ok || !/^image\/(gif|webp)$/.test(type) || len > MEDIA_MAX_BYTES) {
    return res.status(502).json({ error: 'GIF could not be loaded' });
  }
  const buf = Buffer.from(await up.arrayBuffer());
  if (buf.length > MEDIA_MAX_BYTES) return res.status(502).json({ error: 'GIF could not be loaded' });
  res.set({
    'Content-Type': type,
    'Cache-Control': 'private, max-age=604800, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
  }).send(buf);
});

export default router;
