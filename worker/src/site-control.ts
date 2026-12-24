// 1.5 site control: lockdown, resting mode, feature kill switches, D1 budget guard and the usage card.
// Config is one row in the existing settings table (key 'site_control'), read through kv-cache `cached()` with a short
// TTL so every API request is gated from isolate memory (no D1 read in the common case). Staff always bypass.
import type { Context, Next } from 'hono';
import type { AppEnv, Env } from './env';
import { first, now, run } from './db';
import { cached, uncache } from './kv-cache';
import { HttpError, tokenFromRequest, later } from './http';
import { verifyToken } from './security';
import { isStaff } from './permissions';
import { getAllSettings } from './settings';
import { EMBEDDED } from './embedded-assets';

export type Lockdown = 'off' | 'staff-only' | 'resting';
export const FEATURES = ['uploads', 'gifs', 'polls', 'dms', 'ai', 'calls'] as const;
export type Feature = (typeof FEATURES)[number];
export interface SiteConfig {
  lockdown: Lockdown;
  restingMessage: string;
  killSwitches: Record<string, boolean>;
  dbBudget: { dailyRowsCap: number | null; autoDisableAt: number | null }; // autoDisableAt = percent of the cap (1-100)
}
export const SITE_KEY = 'site_control';
const CACHE_KEY = 'site:config';
const CONFIG_TTL = 15_000;
export const DEFAULT_RESTING = 'SillyChat is resting. Please come back soon.';
export const DEFAULT_ROWS_CAP = 5_000_000; // D1 free tier: rows read per day

const defaults = (): SiteConfig => ({ lockdown: 'off', restingMessage: '', killSwitches: {}, dbBudget: { dailyRowsCap: null, autoDisableAt: null } });

export function normalizeSite(v: unknown): SiteConfig {
  const o = (v && typeof v === 'object' ? v : {}) as any;
  const d = defaults();
  const ks: Record<string, boolean> = {};
  // Always list every feature (off = false) so the admin page can show a switch for each one.
  for (const f of FEATURES) ks[f] = !!(o.killSwitches && typeof o.killSwitches === 'object' && o.killSwitches[f] === true);
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : null);
  return {
    lockdown: o.lockdown === 'staff-only' || o.lockdown === 'resting' ? o.lockdown : 'off',
    restingMessage: typeof o.restingMessage === 'string' ? o.restingMessage.slice(0, 300) : d.restingMessage,
    killSwitches: ks,
    dbBudget: { dailyRowsCap: num(o.dbBudget?.dailyRowsCap), autoDisableAt: (() => { const n = num(o.dbBudget?.autoDisableAt); return n == null ? null : Math.min(100, n); })() },
  };
}

export const getSite = (env: Env): Promise<SiteConfig> => cached(env.DB, CACHE_KEY, CONFIG_TTL, async () => {
  const row = await first<{ value: string }>(env.DB, 'SELECT value FROM settings WHERE key = ?', SITE_KEY);
  let v: unknown = null;
  try { v = row ? JSON.parse(row.value) : null; } catch { v = null; }
  return normalizeSite(v);
});

export async function saveSite(env: Env, cfg: SiteConfig) {
  await run(env.DB, 'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', SITE_KEY, JSON.stringify(cfg));
  await uncache(env.DB, CACHE_KEY);
}

export const nextUtcMidnight = (t = Date.now()) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };

// ---- resting detection --------------------------------------------------------------------------------------------
// A D1 "daily limit" error flips this isolate into resting mode until the quota resets (00:00 UTC), so later requests
// are answered without touching D1 at all.
const LIMIT_RE = /daily row (read|write) limit|exceeded D1|D1 free tier|D1_ERROR.*limit/i;
let dbLimitUntil = 0;
export const isDbLimitError = (err: unknown) => LIMIT_RE.test(String((err as Error)?.message ?? '') + String((err as any)?.cause?.message ?? ''));
export function markDbLimit(err?: unknown) { if (err === undefined || isDbLimitError(err)) dbLimitUntil = nextUtcMidnight(); }
let budgetTrippedUntil = 0;

const OPEN_PATHS = (p: string) => p.startsWith('/api/auth/') || p === '/api/meta' || p === '/api/health' || p === '/api/public/notice';

async function staffRequest(c: Context<AppEnv>): Promise<boolean> {
  const payload = await verifyToken(c.env, tokenFromRequest(c as any));
  if (!payload) return false;
  const u = await first<{ role: string; token_version: number; banned_at: number | null; powers_frozen_at: number | null }>(c.env.DB, 'SELECT role, token_version, banned_at, powers_frozen_at FROM users WHERE id = ?', payload.sub);
  return !!u && !u.banned_at && (u.powers_frozen_at == null || u.role === 'owner') && payload.tv === (u.token_version ?? 0) && isStaff(u.role);
}

export function restingResponse(c: Context<AppEnv>, message: string) {
  return c.json({ error: message, resting: true, message, resetAt: nextUtcMidnight() }, 503);
}

/** Kill-switch feature for a request (cheap string checks; null when the route is not gated). */
function featureOf(method: string, path: string): Feature | null {
  if (path.startsWith('/api/gifs/')) return 'gifs';
  if (method === 'POST' && (path === '/api/uploads' || path === '/api/uploads/')) return 'uploads';
  if (method === 'POST' && /^\/api\/conversations\/\d+\/polls\/?$/.test(path)) return 'polls';
  return null;
}

/** Middleware for /api/*: resting mode, then kill switches. One cached config read per request. */
export async function siteGate(c: Context<AppEnv>, next: Next) {
  const path = new URL(c.req.url).pathname;
  if (OPEN_PATHS(path)) return next();
  const t = now();
  if (dbLimitUntil > t || budgetTrippedUntil > t) return restingResponse(c, DEFAULT_RESTING); // D1 is spent: nobody is identified, nothing reads it
  let cfg: SiteConfig;
  try { cfg = await getSite(c.env); } catch (err) {
    if (isDbLimitError(err)) { markDbLimit(); return restingResponse(c, DEFAULT_RESTING); }
    return next(); // fail open: a broken config read must not take the site down
  }
  if (cfg.dbBudget.dailyRowsCap && cfg.dbBudget.autoDisableAt) later(c as any, checkBudget(c.env, cfg));
  if (cfg.lockdown === 'resting') {
    if (!(await staffRequest(c))) return restingResponse(c, cfg.restingMessage || DEFAULT_RESTING);
    return next();
  }
  const feature = featureOf(c.req.method, path);
  if (feature && cfg.killSwitches[feature] && !(await staffRequest(c))) {
    throw new HttpError(503, `${feature === 'gifs' ? 'GIFs are' : feature + ' are'} paused by staff right now`, { killSwitch: feature });
  }
  return next();
}

/** sendMessage / DM-create hook: staff-only lockdown and the dms kill switch. Staff are never blocked. */
export async function enforceSiteSend(env: Env, user: { role: string }, conv?: { type?: string } | null) {
  if (isStaff(user.role)) return;
  const cfg = await getSite(env);
  if (cfg.lockdown === 'staff-only') throw new HttpError(403, 'Only staff can send messages right now', { lockdown: 'staff-only' });
  if (conv?.type === 'dm' && cfg.killSwitches.dms) throw new HttpError(403, 'Direct messages are paused by staff right now', { killSwitch: 'dms' });
}
export async function enforceFeature(env: Env, user: { role: string }, feature: Feature) {
  if (isStaff(user.role)) return;
  if ((await getSite(env)).killSwitches[feature]) throw new HttpError(403, `${feature} is paused by staff right now`, { killSwitch: feature });
}

/** HTML requests (embedded-assets deploys, where the Worker serves pages) get the static resting page while resting. */
export async function restingPageFor(c: Context<AppEnv>): Promise<Response | null> {
  let resting = dbLimitUntil > now() || budgetTrippedUntil > now();
  if (!resting) { try { resting = (await getSite(c.env)).lockdown === 'resting'; } catch (err) { if (isDbLimitError(err)) { markDbLimit(); resting = true; } } }
  if (!resting) return null;
  const path = new URL(c.req.url).pathname;
  if (/\.[a-z0-9]{2,5}$/i.test(path) && !path.endsWith('.html')) return null; // scripts, styles and images still load
  const url = new URL('/next/resting.html', c.req.url);
  if (c.env.ASSETS) {
    const r = await c.env.ASSETS.fetch(new Request(url));
    if (r.ok) return new Response(r.body, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '600' } });
  }
  const f = EMBEDDED['/next/resting.html']; // embedded deploys (no ASSETS binding)
  if (!f) return null;
  return new Response(Uint8Array.from(atob(f.b64), (ch) => ch.charCodeAt(0)), { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '600' } });
}
export const restingActive = async (env: Env) => {
  if (dbLimitUntil > now() || budgetTrippedUntil > now()) return true;
  try { return (await getSite(env)).lockdown === 'resting'; } catch (err) { if (isDbLimitError(err)) { markDbLimit(); return true; } return false; }
};

// ---- usage (Cloudflare GraphQL) -------------------------------------------------------------------------------------
export interface Usage {
  rowsReadToday: number | null; rowsWrittenToday: number | null; cap: number; resetAt: number;
  topQueries: { query: string; rowsRead: number; rowsWritten: number; count: number }[] | null; fetchedAt: number | null;
}
const USAGE_TTL = 5 * 60_000;

/** Token: the CF_API_TOKEN secret (or the existing admin-set cf_analytics_token). Never hardcoded. */
async function cfToken(env: Env): Promise<string> {
  const direct = (env as any).CF_API_TOKEN as string | undefined;
  if (direct) return direct;
  try { return (await getAllSettings(env)).cf_analytics_token || ''; } catch { return ''; }
}

export async function getUsage(env: Env, cap: number): Promise<Usage> {
  const base: Usage = { rowsReadToday: null, rowsWrittenToday: null, cap, resetAt: nextUtcMidnight(), topQueries: null, fetchedAt: null };
  const token = await cfToken(env);
  const account = env.CF_ACCOUNT_ID;
  if (!token || !account) return base;
  const v = await cached(env.DB, 'x:usage', USAGE_TTL, async () => {
    const day = new Date().toISOString().slice(0, 10);
    const start = `${day}T00:00:00Z`;
    const end = new Date().toISOString();
    const dbFilter = env.D1_DATABASE_ID ? ', databaseId: $db' : '';
    const q = `query($a: String!, $d: Date!, $s: Time!, $e: Time!${env.D1_DATABASE_ID ? ', $db: string' : ''}) { viewer { accounts(filter: { accountTag: $a }) {
      totals: d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date: $d${dbFilter} }) { sum { rowsRead rowsWritten } }
      top: d1QueriesAdaptiveGroups(limit: 5, orderBy: [sum_rowsRead_DESC], filter: { datetime_geq: $s, datetime_leq: $e${dbFilter} }) { count sum { rowsRead rowsWritten } dimensions { query } }
    } } }`;
    try {
      const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: q, variables: { a: account, d: day, s: start, e: end, ...(env.D1_DATABASE_ID ? { db: env.D1_DATABASE_ID } : {}) } }),
      });
      const json: any = await res.json();
      const acct = json?.data?.viewer?.accounts?.[0];
      if (!res.ok || !acct) return null;
      const sum = (k: string) => (acct.totals ?? []).reduce((n: number, g: any) => n + Number(g.sum?.[k] ?? 0), 0);
      return {
        rowsReadToday: sum('rowsRead'), rowsWrittenToday: sum('rowsWritten'), fetchedAt: Date.now(),
        topQueries: (acct.top ?? []).map((g: any) => ({ query: String(g.dimensions?.query ?? '').slice(0, 300), rowsRead: Number(g.sum?.rowsRead ?? 0), rowsWritten: Number(g.sum?.rowsWritten ?? 0), count: Number(g.count ?? 0) })),
      };
    } catch { return null; }
  });
  return v ? { ...base, ...v } : base;
}

let budgetCheckedAt = 0;
/** Auto-disable: when today's rows read pass autoDisableAt % of the cap, answer "resting" until the quota resets. */
async function checkBudget(env: Env, cfg: SiteConfig) {
  if (now() - budgetCheckedAt < USAGE_TTL) return;
  budgetCheckedAt = now();
  const cap = cfg.dbBudget.dailyRowsCap!;
  const u = await getUsage(env, cap);
  if (u.rowsReadToday != null && u.rowsReadToday >= (cap * cfg.dbBudget.autoDisableAt!) / 100) budgetTrippedUntil = nextUtcMidnight();
}
export const forgetUsage = (env: Env) => uncache(env.DB, 'x:usage');
