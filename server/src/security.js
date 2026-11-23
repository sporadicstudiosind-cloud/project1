import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const isProd = process.env.NODE_ENV === 'production';
if (isProd && !process.env.JWT_SECRET) throw new Error('JWT_SECRET must be set in production');
const SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';

export const COOKIE_NAME = 'sc_token';
export const TOKEN_TTL_SEC = 60 * 60 * 24 * 30;
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: TOKEN_TTL_SEC * 1000, path: '/' };

const N = process.env.NODE_ENV === 'test' ? 1024 : 16384;
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N });
  return `scrypt$${N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  try {
    const [, n, s, h] = stored.split('$');
    const expected = Buffer.from(h, 'base64');
    const actual = crypto.scryptSync(pw, Buffer.from(s, 'base64'), expected.length, { N: Number(n) });
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
export const signToken = (userId) => jwt.sign({ sub: userId }, SECRET, { expiresIn: TOKEN_TTL_SEC });
export function verifyToken(token) {
  try { const p = jwt.verify(token, SECRET); return { sub: Number(p.sub) }; } catch { return null; }
}
export function parseCookie(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
