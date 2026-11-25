import { findSevere } from './severe-filter';
import type { Env } from './env';
import { getAllSettings } from './settings';
import { matchBlocklist } from './blocklist';

// KLIPY GIF search (docs/SPEC-gifs.md). Mirrors server/src/gifs.js: same URL rules, filters, cache and limits.
// Nothing is downloaded or stored by us; search results are proxied and only static.klipy.com URLs pass through.

/** Only KLIPY-hosted image URLs may be shown or sent as a GIF attachment (same rule as routes/messages.ts). */
export const GIF_URL_RE = /^https:\/\/static\.klipy\.com\/(?!.*\.\.)[A-Za-z0-9/_.-]+\.(gif|webp)$/;
const MP4_URL_RE = /^https:\/\/static\.klipy\.com\/(?!.*\.\.)[A-Za-z0-9/_.-]+\.mp4$/;

export const GIF_QUERY_MAX = 50;
const PER_PAGE = 24;
const FORMAT_FILTER = 'gif,webp,mp4';
const TIMEOUT_MS = 6000;
const CACHE_TTL_S = 60;
const RATE_PER_MIN = 30;
const RATE_WINDOW_MS = 60_000;
const CACHE_ORIGIN = 'https://gif-cache.invalid';
const DEFAULT_BASE = 'https://api.klipy.com';

export type GifMedia = { url: string; width: number; height: number };
export type Gif = { id: string; title: string; preview: GifMedia; full: GifMedia; mp4?: string };
export type GifPage = { items: Gif[]; hasNext: boolean };

export class GifUnavailableError extends Error {}

/** The KLIPY key (admin-set, else the KLIPY_API_KEY secret) and whether GIFs are switched on. Key is never returned. */
export type GifConfig = { key: string; enabled: boolean; blocklist: unknown };
export async function gifConfig(env: Env): Promise<GifConfig> {
  const s = await getAllSettings(env);
  const key = String(s.klipy_api_key || env.KLIPY_API_KEY || '').trim();
  return { key, enabled: s.gifs_enabled !== false && key !== '', blocklist: s.blocklist };
}

/** Stable, non-identifying per-user id for KLIPY's customer_id (HMAC of the user id, keyed by the server secret). */
export async function customerIdFor(env: Env, userId: number): Promise<string> {
  const secret = env.JWT_SECRET && env.JWT_SECRET.length >= 16 ? env.JWT_SECRET : 'dev-insecure-secret-change-me';
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(String(userId)));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// Per-isolate request budget (30/min, best effort).
const hitsByUser = new Map<number, number[]>();
/** False when the user is over budget. */
export function takeGifRequest(userId: number, t = Date.now()): boolean {
  if (hitsByUser.size > 10_000) hitsByUser.clear();
  const recent = (hitsByUser.get(userId) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
  if (recent.length >= RATE_PER_MIN) { hitsByUser.set(userId, recent); return false; }
  recent.push(t);
  hitsByUser.set(userId, recent);
  return true;
}

function safeMedia(src: any, re: RegExp): GifMedia | null {
  if (!src || typeof src.url !== 'string' || !re.test(src.url)) return null;
  return { url: src.url, width: Number(src.width) || 0, height: Number(src.height) || 0 };
}

/** Maps one KLIPY item to our Gif shape. Items without a usable KLIPY-hosted image are dropped (null). */
export function toGif(item: any): Gif | null {
  if (!item || typeof item !== 'object' || item.id == null) return null;
  const file = item.file && typeof item.file === 'object' ? item.file : {};
  const pick = (size: string, kinds: string[]) => {
    for (const k of kinds) {
      const src = file[size]?.[k];
      if (src) return src;
    }
    return null;
  };
  const full = safeMedia(pick('md', ['gif']) ?? pick('hd', ['gif']), GIF_URL_RE);
  if (!full) return null;
  const preview = safeMedia(pick('sm', ['webp', 'gif']) ?? pick('xs', ['webp', 'gif']), GIF_URL_RE) ?? full;
  const gif: Gif = { id: String(item.id), title: String(item.title ?? '').slice(0, 200), preview, full };
  const mp4 = safeMedia(pick('md', ['mp4']), MP4_URL_RE);
  if (mp4) gif.mp4 = mp4.url;
  return gif;
}

async function cacheGet(key: string): Promise<GifPage | null> {
  try {
    const hit = await caches.default.match(new Request(`${CACHE_ORIGIN}/${key}`));
    return hit ? ((await hit.json()) as GifPage) : null;
  } catch {
    return null;
  }
}
async function cachePut(key: string, value: GifPage) {
  try {
    await caches.default.put(new Request(`${CACHE_ORIGIN}/${key}`), new Response(JSON.stringify(value), {
      headers: { 'content-type': 'application/json', 'cache-control': `max-age=${CACHE_TTL_S}` },
    }));
  } catch { /* caching is best effort */ }
}

async function fetchPage(env: Env, cfg: GifConfig, kind: 'search' | 'trending', p: { q: string; page: number; locale?: string; userId: number }): Promise<GifPage> {
  // Identical requests share a cache entry. The key-less, customer-less query string is the cache key.
  const shared = new URLSearchParams({
    page: String(p.page), per_page: String(PER_PAGE), content_filter: 'high', format_filter: FORMAT_FILTER,
  });
  if (kind === 'search') shared.set('q', p.q);
  if (p.locale) shared.set('locale', p.locale);
  const cacheKey = `${kind}?${shared}`;
  const hit = await cacheGet(cacheKey);
  if (hit) return hit;

  const params = new URLSearchParams(shared);
  params.set('customer_id', await customerIdFor(env, p.userId));
  const base = (env.KLIPY_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
  // The key sits in the path (KLIPY's design). It must never be logged or returned.
  const url = `${base}/api/v1/${encodeURIComponent(cfg.key)}/gifs/${kind}?${params}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GifUnavailableError('network');
  }
  if (!res.ok) {
    console.warn(`[gifs] KLIPY ${kind} responded ${res.status}`);
    throw new GifUnavailableError(`status ${res.status}`);
  }
  const json: any = await res.json().catch(() => null);
  if (!json || json.result === false || !json.data || typeof json.data !== 'object') {
    throw new GifUnavailableError('bad payload');
  }
  const list: any[] = Array.isArray(json.data.data) ? json.data.data : [];
  const value: GifPage = { items: list.map(toGif).filter((g): g is Gif => g !== null), hasNext: json.data.has_next === true };
  await cachePut(cacheKey, value);
  return value;
}

/**
 * Search GIFs. An empty query returns trending. A query matching the admin blocklist returns no results and never
 * reaches KLIPY. Throws GifUnavailableError when KLIPY cannot answer.
 */
export async function searchGifs(env: Env, cfg: GifConfig, p: { q: string; page: number; locale?: string; userId: number }): Promise<GifPage> {
  if (!cfg.key) throw new GifUnavailableError('no key');
  if (!p.q) return fetchPage(env, cfg, 'trending', p);
  if (findSevere(p.q) || matchBlocklist(p.q, cfg.blocklist).length > 0) return { items: [], hasNext: false };
  return fetchPage(env, cfg, 'search', p);
}

export async function trendingGifs(env: Env, cfg: GifConfig, p: { page: number; locale?: string; userId: number }): Promise<GifPage> {
  if (!cfg.key) throw new GifUnavailableError('no key');
  return fetchPage(env, cfg, 'trending', { ...p, q: '' });
}
