import { sign, verify } from 'hono/jwt';
import type { Env } from './env';

// Passwords: PBKDF2-SHA256 via WebCrypto (Workers caps PBKDF2 at 100k iterations). The iteration count is stored
// in each hash so it can be tuned later; if hashing ever exceeds the free plan's 10 ms CPU, lower PBKDF2_ITERATIONS.
export const PBKDF2_ITERATIONS = 100_000;
export const COOKIE_NAME = 'sc_token';
export const TOKEN_TTL_SEC = 60 * 60 * 24 * 30;

const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password: string, salt: Uint8Array, iterations: number, bytes = 32) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, bytes * 8));
}
export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}
export async function verifyPassword(password: string, stored: string) {
  try {
    const [kind, it, s, h] = stored.split('$');
    if (kind !== 'pbkdf2') return false; // scrypt hashes from the Node server can't be verified here (see MIGRATING)
    const expected = unb64(h);
    const actual = await pbkdf2(password, unb64(s), Number(it), expected.length);
    let diff = actual.length ^ expected.length;
    for (let i = 0; i < expected.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch { return false; }
}

function secret(env: Env) {
  if (env.JWT_SECRET && env.JWT_SECRET.length >= 16) return env.JWT_SECRET;
  if (env.DEV_INSECURE_COOKIES === '1') return 'dev-insecure-secret-change-me';
  throw new Error('JWT_SECRET is not set (npx wrangler secret put JWT_SECRET)');
}
export const signToken = (env: Env, userId: number, tokenVersion = 0) =>
  sign({ sub: userId, tv: tokenVersion, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC }, secret(env), 'HS256');
export async function verifyToken(env: Env, token: string): Promise<{ sub: number; tv: number } | null> {
  if (!token) return null;
  try {
    const p = await verify(token, secret(env), 'HS256');
    return { sub: Number(p.sub), tv: Number(p.tv ?? 0) };
  } catch { return null; }
}
export const cookieOptions = (env: Env) => ({
  httpOnly: true, sameSite: 'Lax' as const, secure: env.DEV_INSECURE_COOKIES !== '1', path: '/', maxAge: TOKEN_TTL_SEC,
});
export function parseCookie(header = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
