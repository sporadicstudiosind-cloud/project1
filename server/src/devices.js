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

// ---- account purge ---- Same as worker/migrations/0033_account_purge.sql: when a banned or suspended account is
// deleted, its device links go with it, so the sign-up pause is kept here instead (until the suspension would have
// ended; NULL = the account was banned). user_id = the deleted account (no FK). Written by account-purge.js.
db.exec(`CREATE TABLE IF NOT EXISTS device_signup_holds (
  device_hash TEXT PRIMARY KEY,
  user_id INTEGER,
  until INTEGER,
  created_at INTEGER NOT NULL
);`);

/** Id of a currently banned/suspended, non-exempt account linked to this device (or of a deleted one that was), or null. */
export function blockingAccountFor(deviceId) {
  const hash = hashDevice(deviceId);
  const t = now();
  const row = db.prepare(`SELECT u.id FROM device_links d JOIN users u ON u.id = d.user_id
    WHERE d.device_hash = ? AND d.exempt = 0
      AND (u.banned_at IS NOT NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until > ?))
    LIMIT 1`).get(hash, t);
  if (row) return row.id;
  const hold = db.prepare('SELECT user_id FROM device_signup_holds WHERE device_hash = ? AND (until IS NULL OR until > ?)').get(hash, t);
  return hold ? (hold.user_id ?? 0) : null;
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

// ---- device ban ---- (escalation, owner-chosen; same logic as worker/src/devices.ts)
// A device hash in device_bans (not expired) cannot register, sign in or use a session. Cost: the active bans are kept
// in memory and re-read at most once a minute (and at once after a ban/unban in this process); when there are none,
// requireAuth does no work at all. Otherwise it is a SHA-256 (memoised) and a Map lookup. Banning also bumps the
// token_version of every account seen on those devices and drops their sockets, so they are kicked out right away.
export const DEVICE_BANNED_MESSAGE = 'This device has been blocked from SillyChat.';
const BAN_CACHE_MS = 60_000;
const ATTEMPT_AUDIT_MS = 10 * 60 * 1000; // device.blocked_attempt is logged at most once per device+kind per 10 min
let banCache = null; // Map<hash, {exp: number|null, uid: number|null}>
let banCacheAt = 0;
const hashMemo = new Map();
const attemptLogged = new Map();

function activeBans() {
  const t = now();
  if (!banCache || t - banCacheAt > BAN_CACHE_MS) {
    banCache = new Map(db.prepare('SELECT device_hash, expires_at, user_id FROM device_bans WHERE expires_at IS NULL OR expires_at > ?')
      .all(t).map((r) => [r.device_hash, { exp: r.expires_at, uid: r.user_id }]));
    banCacheAt = t;
  }
  return banCache;
}
export const invalidateDeviceBans = () => { banCache = null; };

function memoHash(id) {
  let h = hashMemo.get(id);
  if (!h) {
    if (hashMemo.size > 10_000) hashMemo.clear();
    h = hashDevice(id);
    hashMemo.set(id, h);
  }
  return h;
}

/** The ban hit by any of these device ids, as {hash, uid}, or null. */
export function bannedDevice(ids) {
  const bans = activeBans();
  if (bans.size === 0) return null;
  for (const id of ids) {
    if (!validDeviceId(id)) continue;
    const hash = memoHash(id);
    const b = bans.get(hash);
    if (b && (b.exp == null || b.exp > now())) return { hash, uid: b.uid };
  }
  return null;
}
/** Device ids a request carries: the cookie and the header fallback. */
export const requestDeviceIds = (req) => [req.cookies?.[DEVICE_COOKIE], String(req.headers[DEVICE_HEADER] ?? '').toLowerCase()];

/** Audits a refused attempt from a banned device (throttled per device+kind). */
export function noteBlockedAttempt(ban, via, userId = null, details = {}) {
  const key = `${ban.hash}:${via}`;
  const t = now();
  if (t - (attemptLogged.get(key) ?? 0) < ATTEMPT_AUDIT_MS) return;
  if (attemptLogged.size > 10_000) attemptLogged.clear();
  attemptLogged.set(key, t);
  db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)')
    .run(null, 'device.blocked_attempt', 'user', userId ?? ban.uid, JSON.stringify({ via, ...details }), t);
}

/** Admin view: this user's active device bans and the OTHER accounts seen on the same devices (usernames only). */
export function deviceBanInfo(userId) {
  const rows = db.prepare(`SELECT reason, expires_at FROM device_bans
    WHERE (user_id = ? OR device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?))
      AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC`).all(userId, userId, now());
  const alts = db.prepare(`SELECT DISTINCT u.id, u.username FROM device_links a
    JOIN device_links b ON b.device_hash = a.device_hash AND b.user_id != a.user_id
    JOIN users u ON u.id = b.user_id WHERE a.user_id = ? ORDER BY u.username LIMIT 50`).all(userId);
  const forever = rows.some((r) => r.expires_at == null);
  return {
    banned: rows.length,
    reason: rows[0]?.reason ?? '',
    expiresAt: rows.length && !forever ? Math.max(...rows.map((r) => r.expires_at)) : null,
    alts: alts.map((a) => ({ id: a.id, username: a.username })),
  };
}

/** True when the two accounts share a device. */
export const sharesDevice = (a, b) => !!db.prepare(`SELECT 1 FROM device_links x JOIN device_links y ON y.device_hash = x.device_hash
  WHERE x.user_id = ? AND y.user_id = ? LIMIT 1`).get(a, b);

/**
 * Bans every device linked to `userId` and revokes the sessions of every account seen on them (except the actor).
 * Returns {devices, accounts} (ids whose sockets the caller should drop), or null when no device is linked.
 */
export function banUserDevices(userId, actorId, { reason = '', days = null } = {}) {
  const hashes = db.prepare('SELECT device_hash FROM device_links WHERE user_id = ?').all(userId).map((r) => r.device_hash);
  if (!hashes.length) return null;
  const t = now();
  const exp = days ? t + days * 24 * 60 * 60 * 1000 : null;
  const ins = db.prepare(`INSERT INTO device_bans (device_hash, user_id, banned_by, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(device_hash) DO UPDATE SET user_id = excluded.user_id, banned_by = excluded.banned_by, reason = excluded.reason,
      created_at = excluded.created_at, expires_at = excluded.expires_at`);
  for (const h of hashes) ins.run(h, userId, actorId, reason, t, exp);
  const accounts = db.prepare(`SELECT DISTINCT user_id FROM device_links
    WHERE device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?) AND user_id != ?`).all(userId, actorId).map((r) => r.user_id);
  const bump = db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?');
  for (const id of accounts) bump.run(id);
  invalidateDeviceBans();
  return { devices: hashes.length, accounts };
}

/** Lifts the device bans issued through this user or covering any of their devices. Returns how many were removed. */
export function unbanUserDevices(userId) {
  const n = db.prepare(`DELETE FROM device_bans WHERE user_id = ? OR device_hash IN (SELECT device_hash FROM device_links WHERE user_id = ?)`)
    .run(userId, userId).changes;
  invalidateDeviceBans();
  return n;
}
// ---- end device ban ----
