import { findSevere } from './severe-filter.js';
import crypto from 'node:crypto';
import { getSetting } from './settings.js';
import { matchBlocklist } from './blocklist.js';

// KLIPY GIF search (see docs/SPEC-gifs.md). Nothing is downloaded or stored by us: we only proxy search results and
// pass through static.klipy.com media URLs that the browser loads directly.

/** Only KLIPY-hosted image URLs may be shown or sent as a GIF attachment (same rule as routes/messages.js). */
export const GIF_URL_RE = /^https:\/\/static\.klipy\.com\/(?!.*\.\.)[A-Za-z0-9/_.-]+\.(gif|webp)$/;
const MP4_URL_RE = /^https:\/\/static\.klipy\.com\/(?!.*\.\.)[A-Za-z0-9/_.-]+\.mp4$/;

export const GIF_QUERY_MAX = 50;
const PER_PAGE = 24;
const FORMAT_FILTER = 'gif,webp,mp4';
const TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 200;
const RATE_PER_MIN = 30;
const RATE_WINDOW_MS = 60_000;

export class GifUnavailableError extends Error {}

const upstreamBase = () => (process.env.KLIPY_BASE_URL || 'https://api.klipy.com').replace(/\/+$/, '');

/** The KLIPY key: the admin-set value, else the KLIPY_API_KEY env fallback. Never returned to clients. */
export function klipyApiKey() {
  return String(getSetting('klipy_api_key') || process.env.KLIPY_API_KEY || '').trim();
}

/** GIFs are on only when the admin has not switched them off AND a key is configured. */
export function gifsEnabled() {
  return getSetting('gifs_enabled') !== false && klipyApiKey() !== '';
}

/** Stable, non-identifying per-user id for KLIPY's customer_id (HMAC of the user id, keyed by the server secret). */
export function customerIdFor(userId) {
  const secret = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';
  return crypto.createHmac('sha256', secret).update(String(userId)).digest('hex').slice(0, 32);
}

// --- best-effort in-memory caches (per process) ---
const memo = new Map(); // cacheKey -> { at, value }
function memoGet(k) {
  const e = memo.get(k);
  if (!e) return undefined;
  if (Date.now() - e.at > CACHE_TTL_MS) { memo.delete(k); return undefined; }
  return e.value;
}
function memoSet(k, value) {
  memo.delete(k);
  memo.set(k, { at: Date.now(), value });
  if (memo.size > CACHE_MAX) memo.delete(memo.keys().next().value);
}

const hitsByUser = new Map(); // userId -> [timestamps]
/** Per-user request budget (30/min, best effort). Returns false when the user is over budget. */
export function takeGifRequest(userId, t = Date.now()) {
  if (hitsByUser.size > 10_000) hitsByUser.clear();
  const recent = (hitsByUser.get(userId) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
  if (recent.length >= RATE_PER_MIN) { hitsByUser.set(userId, recent); return false; }
  recent.push(t);
  hitsByUser.set(userId, recent);
  return true;
}

function safeMedia(src, re) {
  if (!src || typeof src.url !== 'string' || !re.test(src.url)) return null;
  return { url: src.url, width: Number(src.width) || 0, height: Number(src.height) || 0 };
}

/** Maps one KLIPY item to our Gif shape. Items without a usable KLIPY-hosted image are dropped (null). */
export function toGif(item) {
  if (!item || typeof item !== 'object' || item.id == null) return null;
  const file = item.file && typeof item.file === 'object' ? item.file : {};
  const pick = (size, kinds) => {
    for (const k of kinds) {
      const src = file[size]?.[k];
      if (src) return src;
    }
    return null;
  };
  const full = safeMedia(pick('md', ['gif']) ?? pick('hd', ['gif']), GIF_URL_RE);
  if (!full) return null;
  const preview = safeMedia(pick('sm', ['webp', 'gif']) ?? pick('xs', ['webp', 'gif']), GIF_URL_RE) ?? full;
  const gif = {
    id: String(item.id),
    title: String(item.title ?? '').slice(0, 200),
    preview,
    full,
  };
  const mp4 = safeMedia(pick('md', ['mp4']), MP4_URL_RE);
  if (mp4) gif.mp4 = mp4.url;
  return gif;
}

async function fetchPage(kind, { q, page, locale, userId }) {
  const key = klipyApiKey();
  if (!key) throw new GifUnavailableError('no key');
  // Identical requests share a cache entry. The key-less, customer-less query string is the cache key.
  const shared = new URLSearchParams({
    page: String(page), per_page: String(PER_PAGE), content_filter: 'high', format_filter: FORMAT_FILTER,
  });
  if (kind === 'search') shared.set('q', q);
  if (locale) shared.set('locale', locale);
  const cacheKey = `${kind}?${shared}`;
  const hit = memoGet(cacheKey);
  if (hit) return hit;

  const params = new URLSearchParams(shared);
  params.set('customer_id', customerIdFor(userId));
  // The key sits in the path (KLIPY's design). It must never be logged or returned.
  const url = `${upstreamBase()}/api/v1/${encodeURIComponent(key)}/gifs/${kind}?${params}`;
  let res;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GifUnavailableError('network');
  }
  if (!res.ok) {
    console.warn(`[gifs] KLIPY ${kind} responded ${res.status}`);
    throw new GifUnavailableError(`status ${res.status}`);
  }
  const json = await res.json().catch(() => null);
  if (!json || json.result === false || !json.data || typeof json.data !== 'object') {
    throw new GifUnavailableError('bad payload');
  }
  const list = Array.isArray(json.data.data) ? json.data.data : [];
  const value = { items: list.map(toGif).filter(Boolean), hasNext: json.data.has_next === true };
  memoSet(cacheKey, value);
  return value;
}

/**
 * Search GIFs. An empty query returns trending. A query matching the admin blocklist returns no results and never
 * reaches KLIPY. Throws GifUnavailableError when KLIPY cannot answer.
 */
export async function searchGifs({ q = '', page = 1, locale, userId }) {
  if (!q) return fetchPage('trending', { page, locale, userId });
  if (findSevere(q) || matchBlocklist(q, getSetting('blocklist') ?? []).length > 0) return { items: [], hasNext: false };
  return fetchPage('search', { q, page, locale, userId });
}

export function trendingGifs({ page = 1, locale, userId }) {
  return fetchPage('trending', { page, locale, userId });
}

/** Public settings view helper: whether a key is configured and a masked hint (last 4 characters only). */
export function klipyKeyStatus() {
  const k = klipyApiKey();
  return { set: k !== '', hint: k ? `…${k.slice(-4)}` : '' };
}
