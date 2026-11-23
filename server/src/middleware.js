import { db } from './db.js';
import { COOKIE_NAME, verifyToken, tokenMatchesUser } from './security.js';

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function tokenFromReq(req) {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  return req.cookies?.[COOKIE_NAME];
}
export function requireAuth(req, _res, next) {
  const payload = verifyToken(tokenFromReq(req) || '');
  if (!payload) return next(new HttpError(401, 'Not authenticated'));
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (!tokenMatchesUser(payload, user)) return next(new HttpError(401, 'Not authenticated'));
  req.user = user;
  next();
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
