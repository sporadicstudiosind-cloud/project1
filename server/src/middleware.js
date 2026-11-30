import { db } from './db.js';
import { COOKIE_NAME, verifyToken, tokenMatchesUser } from './security.js';
import { can, hasConsoleAccess } from './permissions.js';
import { bannedDevice, requestDeviceIds, noteBlockedAttempt, DEVICE_BANNED_MESSAGE } from './devices.js'; // ---- device ban ----

/** `extra` fields (e.g. permission, retryAfter) are copied onto the error and echoed in the JSON body by app.js. */
export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function tokenFromReq(req) {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  return req.cookies?.[COOKIE_NAME];
}
export function requireAuth(req, _res, next) {
  const payload = verifyToken(tokenFromReq(req) || '');
  if (!payload) return next(new HttpError(401, 'Not authenticated'));
  // ---- device ban ---- in-memory check (no query unless the 60s cache is stale; nothing at all while no bans exist).
  const devBan = bannedDevice(requestDeviceIds(req));
  if (devBan) {
    noteBlockedAttempt(devBan, 'session', payload.sub);
    return next(new HttpError(403, DEVICE_BANNED_MESSAGE, { deviceBlocked: true }));
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (user?.banned_at) return next(new HttpError(403, 'This account has been banned'));
  if (!tokenMatchesUser(payload, user)) return next(new HttpError(401, 'Not authenticated'));
  req.user = user;
  if (user.name_held_at != null && nameHoldBlocks(req.method, req.originalUrl)) {
    return next(new HttpError(403, NAME_HELD_MESSAGE, { code: 'name_held' }));
  }
  next();
}

// ---- name holds ---- (name-holds.js) A name-held account may read, rename itself (PATCH /api/users/me, name fields
// only: checked in the route), change its password, sign out and delete itself. Every other write is refused.
export const NAME_HELD_MESSAGE = 'Your account is hidden because your name broke the rules. Change your name to continue.';
const NAME_HOLD_ALLOWED = [
  ['PATCH', /^\/api\/users\/me\/?$/], ['POST', /^\/api\/auth\/(logout|change-password)\/?$/], ['DELETE', /^\/api\/auth\/account\/?$/],
];
export function nameHoldBlocks(method, url) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const path = String(url).split('?')[0];
  return !NAME_HOLD_ALLOWED.some(([m, re]) => m === method && re.test(path));
}
export const validate = (schema, part = 'body') => (req, _res, next) => {
  const r = schema.safeParse(req[part] ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    return next(new HttpError(400, `${i.path.join('.') || part}: ${i.message}`));
  }
  if (part === 'query') Object.defineProperty(req, 'query', { value: r.data, writable: true });
  else req[part] = r.data;
  next();
};
export function requireMember(convId, userId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  const m = db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId);
  if (!m) throw new HttpError(403, 'Not a member of this conversation');
  return { conv, member: m };
}

/**
 * Any staff role (owner, admin, mod), or anyone a custom role gives an admin permission. Mounted on every /api/admin
 * route, before the per-route permission.
 */
export function requireStaff(req, _res, next) {
  if (!hasConsoleAccess(req.user)) return next(new HttpError(403, 'Staff only'));
  next();
}
/** Throws the 403 `{error, permission}` shape unless the user holds the permission. */
export function assertPerm(user, perm) {
  if (!can(user, perm)) throw new HttpError(403, 'You do not have permission to do that', { permission: perm });
}
/** Route-level permission gate (use after requireStaff). */
export const requirePerm = (perm) => (req, _res, next) => {
  try { assertPerm(req.user, perm); next(); } catch (e) { next(e); }
};
/** Throws 403 if the user is currently suspended from posting. */
export function assertCanPost(user) {
  if (user?.suspended_until && user.suspended_until > Date.now()) {
    throw new HttpError(403, `Your account is suspended until ${new Date(user.suspended_until).toISOString()}`);
  }
}
/** True if either user has blocked the other. */
export function isBlockedBetween(a, b) {
  return !!db.prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)').get(a, b, b, a);
}
