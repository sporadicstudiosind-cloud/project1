import crypto from 'node:crypto';
import { db, now } from './db.js';

// ---- device bans ---- (same logic as worker/src/devices.ts)
// A random 128-bit device id lives in the long-lived `sc_dev` cookie (mirrored by the client in localStorage and sent
// back as the `x-sc-dev` header if the cookie was cleared). Only its SHA-256 is stored, in device_links, next to the
// accounts that signed in from it. While any linked account is banned or suspended, that device cannot register new
// accounts. Logins are never blocked by this. No fingerprinting: the id is random and means nothing on its own.

export const DEVICE_COOKIE = 'sc_dev';
export const DEVICE_HEADER = 'x-sc-dev';
const DEVICE_RE = /^[0-9a-f]{32}$/;
const MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 24 * 60 * 60 * 1000; // last_seen is refreshed at most once a day per (device, user)
export const DEVICE_BLOCKED_MESSAGE = 'Sign-ups from this device are paused while an account on it is suspended.';

const isProd = process.env.NODE_ENV === 'production';
const deviceCookieOptions = { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: MAX_AGE_MS, path: '/' };

export const validDeviceId = (v) => typeof v === 'string' && DEVICE_RE.test(v);
export const hashDevice = (id) => crypto.createHash('sha256').update(id).digest('hex');

/**
 * The caller's device id: the cookie if valid, else the header fallback (adopted and re-set as the cookie), else a
 * fresh one. Always echoes it in the `x-sc-dev` response header so the client can mirror it. Returns the id.
 */
export function ensureDevice(req, res) {
  const fromCookie = req.cookies?.[DEVICE_COOKIE];
  if (validDeviceId(fromCookie)) {
    res.setHeader(DEVICE_HEADER, fromCookie);
    return fromCookie;
  }
  const fromHeader = String(req.headers[DEVICE_HEADER] ?? '').toLowerCase();
  const id = validDeviceId(fromHeader) ? fromHeader : crypto.randomBytes(16).toString('hex');
  res.cookie(DEVICE_COOKIE, id, deviceCookieOptions);
  res.setHeader(DEVICE_HEADER, id);
  return id;
}

// Per-process memo of the last write per (device, user), so session refreshes do not hit the DB every time.
const touched = new Map();

/** Records that `userId` used this device (insert, or refresh last_seen at most once a day). */
export function linkDevice(deviceId, userId) {
  const hash = hashDevice(deviceId);
  const key = `${hash}:${userId}`;
  const t = now();
  const last = touched.get(key);
  if (last && t - last < TOUCH_EVERY_MS) return;
  if (touched.size > 50_000) touched.clear();
  touched.set(key, t);
  db.prepare(`INSERT INTO device_links (device_hash, user_id, first_seen, last_seen) VALUES (?, ?, ?, ?)
    ON CONFLICT(device_hash, user_id) DO UPDATE SET last_seen = excluded.last_seen
    WHERE device_links.last_seen < excluded.last_seen - ?`).run(hash, userId, t, t, TOUCH_EVERY_MS);
}

/** Id of a currently banned/suspended, non-exempt account linked to this device, or null. */
export function blockingAccountFor(deviceId) {
  const row = db.prepare(`SELECT u.id FROM device_links d JOIN users u ON u.id = d.user_id
    WHERE d.device_hash = ? AND d.exempt = 0
      AND (u.banned_at IS NOT NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until > ?))
    LIMIT 1`).get(hashDevice(deviceId), now());
  return row?.id ?? null;
}

/** Admin summary for a user: linked device count, how many are exempt, and whether they currently block sign-ups. */
export function deviceSummary(userId) {
  const r = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(exempt), 0) AS ex FROM device_links WHERE user_id = ?`).get(userId);
  const u = db.prepare('SELECT banned_at, suspended_until FROM users WHERE id = ?').get(userId);
  const restricted = !!u && (u.banned_at != null || (u.suspended_until != null && u.suspended_until > now()));
  return { devices: r.n, exempt: r.ex, blocking: restricted && r.n - r.ex > 0 };
}

/** 'exempt' | 'unexempt' | 'clear' applied to every device link of the user. */
export function applyDeviceAction(userId, action) {
  if (action === 'clear') db.prepare('DELETE FROM device_links WHERE user_id = ?').run(userId);
  else db.prepare('UPDATE device_links SET exempt = ? WHERE user_id = ?').run(action === 'exempt' ? 1 : 0, userId);
  for (const k of touched.keys()) if (k.endsWith(`:${userId}`)) touched.delete(k);
}
// ---- end device bans ----
