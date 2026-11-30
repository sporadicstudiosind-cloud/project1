import { getCookie, setCookie } from 'hono/cookie';
import { all, batch, first, run, stmt } from './db';
import type { Ctx } from './http';

// ---- device bans ---- (same logic as server/src/devices.js)
// A random 128-bit device id lives in the long-lived `sc_dev` cookie (mirrored by the client in localStorage and sent
// back as the `x-sc-dev` header if the cookie was cleared). Only its SHA-256 is stored, in device_links, next to the
// accounts that signed in from it. While any linked account is banned or suspended, that device cannot register new
// accounts. Logins are never blocked by this. No fingerprinting: the id is random and means nothing on its own.

export const DEVICE_COOKIE = 'sc_dev';
export const DEVICE_HEADER = 'x-sc-dev';
const DEVICE_RE = /^[0-9a-f]{32}$/;
const MAX_AGE_SEC = 400 * 24 * 60 * 60; // the cookie spec's ceiling (Hono refuses more)
const TOUCH_EVERY_MS = 24 * 60 * 60 * 1000; // last_seen is refreshed at most once a day per (device, user)
export const DEVICE_BLOCKED_MESSAGE = 'Sign-ups from this device are paused while an account on it is suspended.';

export const validDeviceId = (v: unknown): v is string => typeof v === 'string' && DEVICE_RE.test(v);

export async function hashDevice(id: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The caller's device id: the cookie if valid, else the header fallback (adopted and re-set as the cookie), else a
 * fresh one. Always echoes it in the `x-sc-dev` response header so the client can mirror it.
 */
export function ensureDevice(c: Ctx): string {
  const fromCookie = getCookie(c, DEVICE_COOKIE);
  if (validDeviceId(fromCookie)) {
    c.header(DEVICE_HEADER, fromCookie);
    return fromCookie;
  }
  const fromHeader = (c.req.header(DEVICE_HEADER) ?? '').toLowerCase();
  let id = fromHeader;
  if (!validDeviceId(id)) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    id = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  setCookie(c, DEVICE_COOKIE, id, {
    httpOnly: true, sameSite: 'Lax', secure: c.env.DEV_INSECURE_COOKIES !== '1', path: '/', maxAge: MAX_AGE_SEC,
  });
  c.header(DEVICE_HEADER, id);
  return id;
}

// Per-isolate memo of the last write per (device, user), so session refreshes rarely touch D1 (writes are budgeted).
const touched = new Map<string, number>();

/** Records that `userId` used this device (insert, or refresh last_seen at most once a day). */
export async function linkDevice(db: D1Database, deviceId: string, userId: number) {
  const hash = await hashDevice(deviceId);
  const key = `${hash}:${userId}`;
  const t = Date.now();
  const last = touched.get(key);
  if (last && t - last < TOUCH_EVERY_MS) return;
  if (touched.size > 50_000) touched.clear();
  touched.set(key, t);
  await run(db, `INSERT INTO device_links (device_hash, user_id, first_seen, last_seen) VALUES (?, ?, ?, ?)
    ON CONFLICT(device_hash, user_id) DO UPDATE SET last_seen = excluded.last_seen
    WHERE device_links.last_seen < excluded.last_seen - ?`, hash, userId, t, t, TOUCH_EVERY_MS);
}

/** Id of a currently banned/suspended, non-exempt account linked to this device, or null. */
export async function blockingAccountFor(db: D1Database, deviceId: string): Promise<number | null> {
  const hash = await hashDevice(deviceId);
  const t = Date.now();
  const row = await first<{ id: number }>(db, `SELECT u.id FROM device_links d JOIN users u ON u.id = d.user_id
    WHERE d.device_hash = ? AND d.exempt = 0
      AND (u.banned_at IS NOT NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until > ?))
    LIMIT 1`, hash, t);
  if (row) return row.id;
  // ---- account purge ---- a deleted banned/suspended account keeps the pause (device_signup_holds, migration 0033)
  const hold = await first<{ user_id: number | null }>(db,
    'SELECT user_id FROM device_signup_holds WHERE device_hash = ? AND (until IS NULL OR until > ?)', hash, t);
  return hold ? (hold.user_id ?? 0) : null;
}

/** Admin summary for a user: linked device count, how many are exempt, and whether they currently block sign-ups. */
export async function deviceSummary(db: D1Database, userId: number) {
  const r = await first<{ n: number; ex: number; banned_at: number | null; suspended_until: number | null }>(db,
    `SELECT COUNT(d.device_hash) AS n, COALESCE(SUM(d.exempt), 0) AS ex, u.banned_at, u.suspended_until
     FROM users u LEFT JOIN device_links d ON d.user_id = u.id WHERE u.id = ? GROUP BY u.id`, userId);
  const n = r?.n ?? 0;
  const ex = r?.ex ?? 0;
  const restricted = !!r && (r.banned_at != null || (r.suspended_until != null && r.suspended_until > Date.now()));
  return { devices: n, exempt: ex, blocking: restricted && n - ex > 0 };
}

/** 'exempt' | 'unexempt' | 'clear' applied to every device link of the user. */
export async function applyDeviceAction(db: D1Database, userId: number, action: 'exempt' | 'unexempt' | 'clear') {
  if (action === 'clear') await run(db, 'DELETE FROM device_links WHERE user_id = ?', userId);
  else await run(db, 'UPDATE device_links SET exempt = ? WHERE user_id = ?', action === 'exempt' ? 1 : 0, userId);
  for (const k of touched.keys()) if (k.endsWith(`:${userId}`)) touched.delete(k);
}
// ---- end device bans ----

// ---- device ban ---- (escalation, owner-chosen; same logic as server/src/devices.js)
// A device hash in device_bans (not expired) cannot register, sign in or use a session. Cost per request:
//  - login/register: one primary-key lookup on device_bans (fresh across isolates, these are rare);
//  - requireAuth and /ws: no query; the active bans are cached per isolate and re-read at most once a minute (one tiny
//    query), and while there are none nothing is hashed. Otherwise one memoised SHA-256 and a Map lookup.
// Banning also bumps token_version for every account seen on the devices and drops their sockets, so they are kicked
// out at once even on isolates whose cache is still a minute old.
export const DEVICE_BANNED_MESSAGE = 'This device has been blocked from SillyChat.';
const BAN_CACHE_MS = 60_000;
const ATTEMPT_AUDIT_MS = 10 * 60 * 1000; // device.blocked_attempt is logged at most once per device+kind per 10 min (per isolate)
type Ban = { hash: string; uid: number | null };
let banCache: Map<string, { exp: number | null; uid: number | null }> | null = null;
let banCacheAt = 0;
const hashMemo = new Map<string, string>();
const attemptLogged = new Map<string, number>();

async function activeBans(db: D1Database) {
  const t = Date.now();
  if (!banCache || t - banCacheAt > BAN_CACHE_MS) {
    const rows = await all<{ device_hash: string; expires_at: number | null; user_id: number | null }>(db,
      'SELECT device_hash, expires_at, user_id FROM device_bans WHERE expires_at IS NULL OR expires_at > ?', t);
    banCache = new Map(rows.map((r) => [r.device_hash, { exp: r.expires_at, uid: r.user_id }]));
    banCacheAt = t;
  }
  return banCache;
}
export const invalidateDeviceBans = () => { banCache = null; };

async function memoHash(id: string) {
  let h = hashMemo.get(id);
  if (!h) {
    if (hashMemo.size > 10_000) hashMemo.clear();
    h = await hashDevice(id);
    hashMemo.set(id, h);
  }
  return h;
}
const validIds = (ids: unknown[]) => [...new Set(ids.filter(validDeviceId))];

/** Cached check (requireAuth, /ws): the ban hit by any of these device ids, or null. */
export async function bannedDevice(db: D1Database, ids: unknown[]): Promise<Ban | null> {
  const bans = await activeBans(db);
  if (bans.size === 0) return null;
  for (const id of validIds(ids)) {
    const hash = await memoHash(id);
    const b = bans.get(hash);
    if (b && (b.exp == null || b.exp > Date.now())) return { hash, uid: b.uid };
  }
  return null;
}
/** Fresh check (login, register): one primary-key lookup. */
export async function bannedDeviceFresh(db: D1Database, ids: unknown[]): Promise<Ban | null> {
  const hashes = await Promise.all(validIds(ids).map(memoHash));
  if (!hashes.length) return null;
  const row = await first<{ device_hash: string; user_id: number | null }>(db, `SELECT device_hash, user_id FROM device_bans
    WHERE device_hash IN (${hashes.map(() => '?').join(',')}) AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`, ...hashes, Date.now());
  return row ? { hash: row.device_hash, uid: row.user_id } : null;
}
/** Device ids a request carries: the cookie and the header fallback. */
export const requestDeviceIds = (c: Ctx) => [getCookie(c, DEVICE_COOKIE), (c.req.header(DEVICE_HEADER) ?? '').toLowerCase()];

/** Audit statement promise for a refused attempt from a banned device (null when throttled). */
export function noteBlockedAttempt(db: D1Database, ban: Ban, via: string, userId: number | null = null, details: Record<string, unknown> = {}) {
  const key = `${ban.hash}:${via}`;
  const t = Date.now();
  if (t - (attemptLogged.get(key) ?? 0) < ATTEMPT_AUDIT_MS) return null;
  if (attemptLogged.size > 10_000) attemptLogged.clear();
  attemptLogged.set(key, t);
  return run(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    null, 'device.blocked_attempt', 'user', userId ?? ban.uid, JSON.stringify({ via, ...details }), t);
}

/** Admin view: this user's active device bans and the OTHER accounts seen on the same devices (usernames only). */
export async function deviceBanInfo(db: D1Database, userId: number) {
  const [rows, alts] = await Promise.all([
    all<{ reason: string; expires_at: number | null }>(db, `SELECT reason, expires_at FROM device_bans
      WHERE (user_id = ? OR device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?))
        AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC`, userId, userId, Date.now()),
    all<{ id: number; username: string }>(db, `SELECT DISTINCT u.id, u.username FROM device_links a
      JOIN device_links b ON b.device_hash = a.device_hash AND b.user_id != a.user_id
      JOIN users u ON u.id = b.user_id WHERE a.user_id = ? ORDER BY u.username LIMIT 50`, userId),
  ]);
  const forever = rows.some((r) => r.expires_at == null);
  return {
    banned: rows.length,
    reason: rows[0]?.reason ?? '',
    expiresAt: rows.length && !forever ? Math.max(...rows.map((r) => r.expires_at ?? 0)) : null,
    alts: alts.map((a) => ({ id: a.id, username: a.username })),
  };
}

/** True when the two accounts share a device. */
export async function sharesDevice(db: D1Database, a: number, b: number) {
  return !!(await first(db, `SELECT 1 AS x FROM device_links x JOIN device_links y ON y.device_hash = x.device_hash
    WHERE x.user_id = ? AND y.user_id = ? LIMIT 1`, a, b));
}

/**
 * Bans every device linked to `userId` and revokes the sessions of every account seen on them (except the actor), in
 * one batch. Returns {devices, accounts} (ids whose sockets the caller should drop), or null when no device is linked.
 */
export async function banUserDevices(db: D1Database, userId: number, actorId: number, { reason = '', days = null }: { reason?: string; days?: number | null }) {
  const [hashes, accounts] = await Promise.all([
    all<{ device_hash: string }>(db, 'SELECT device_hash FROM device_links WHERE user_id = ?', userId),
    all<{ user_id: number }>(db, `SELECT DISTINCT user_id FROM device_links
      WHERE device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?) AND user_id != ?`, userId, actorId),
  ]);
  if (!hashes.length) return null;
  const t = Date.now();
  const exp = days ? t + days * 24 * 60 * 60 * 1000 : null;
  const ids = accounts.map((a) => a.user_id);
  await batch(db, [
    stmt(db, `INSERT INTO device_bans (device_hash, user_id, banned_by, reason, created_at, expires_at)
      SELECT device_hash, ?, ?, ?, ?, ? FROM device_links WHERE user_id = ?
      ON CONFLICT(device_hash) DO UPDATE SET user_id = excluded.user_id, banned_by = excluded.banned_by, reason = excluded.reason,
        created_at = excluded.created_at, expires_at = excluded.expires_at`, userId, actorId, reason, t, exp, userId),
    stmt(db, `UPDATE users SET token_version = token_version + 1 WHERE id IN (SELECT DISTINCT user_id FROM device_links
      WHERE device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?) AND user_id != ?)`, userId, actorId),
  ]);
  invalidateDeviceBans();
  return { devices: hashes.length, accounts: ids };
}

/** Lifts the device bans issued through this user or covering any of their devices. Returns how many were removed. */
export async function unbanUserDevices(db: D1Database, userId: number) {
  const r = await run(db, 'DELETE FROM device_bans WHERE user_id = ? OR device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?)', userId, userId);
  invalidateDeviceBans();
  return r.changes;
}
// ---- end device ban ----
