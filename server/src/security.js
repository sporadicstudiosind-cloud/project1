import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const isProd = process.env.NODE_ENV === 'production';
if (isProd && !process.env.JWT_SECRET) throw new Error('JWT_SECRET must be set in production');
const SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';

export const COOKIE_NAME = 'sc_token';
export const TOKEN_TTL_SEC = 60 * 60 * 24 * 30;
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: TOKEN_TTL_SEC * 1000, path: '/' };

const N = process.env.NODE_ENV === 'test' ? 1024 : 16384;
// Async scrypt runs on libuv's threadpool so hashing never blocks the event loop.
const scrypt = (pw, salt, len, opts) =>
  new Promise((resolve, reject) => crypto.scrypt(pw, salt, len, opts, (e, k) => (e ? reject(e) : resolve(k))));
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pw, salt, 64, { N });
  return `scrypt$${N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export async function verifyPassword(pw, stored) {
  try {
    const [, n, s, h] = stored.split('$');
    const expected = Buffer.from(h, 'base64');
    const actual = await scrypt(pw, Buffer.from(s, 'base64'), expected.length, { N: Number(n) });
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
// `tv` = users.token_version; bumping it (e.g. on password change) revokes every older token.
export const signToken = (userId, tokenVersion = 0) =>
  jwt.sign({ sub: userId, tv: tokenVersion }, SECRET, { expiresIn: TOKEN_TTL_SEC });
export function verifyToken(token) {
  try { const p = jwt.verify(token, SECRET); return { sub: Number(p.sub), tv: Number(p.tv ?? 0) }; } catch { return null; }
}
export const tokenMatchesUser = (payload, user) => !!user && payload.tv === (user.token_version ?? 0);
export function parseCookie(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

