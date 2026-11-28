import { getCookie, setCookie } from 'hono/cookie';
import { first, run } from './db';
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
  const row = await first<{ id: number }>(db, `SELECT u.id FROM device_links d JOIN users u ON u.id = d.user_id
    WHERE d.device_hash = ? AND d.exempt = 0
      AND (u.banned_at IS NOT NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until > ?))
    LIMIT 1`, await hashDevice(deviceId), Date.now());
  return row?.id ?? null;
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
