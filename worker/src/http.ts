import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { z } from 'zod';
import type { AppEnv, UserRow } from './env';
import { first } from './db';
import { COOKIE_NAME, verifyToken } from './security';
import { onlineSet } from './hub';
import { hasConsoleAccess } from './permissions';
import { basePermissionsFor, permissionsFor } from './settings';
import { crCol } from './custom-roles';

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}
export type Ctx = Context<AppEnv>;

export function tokenFromRequest(c: Ctx) {
  const h = c.req.header('authorization');
  if (h?.startsWith('Bearer ')) return h.slice(7);
  return getCookie(c, COOKIE_NAME) ?? '';
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const payload = await verifyToken(c.env, tokenFromRequest(c));
  if (!payload) throw new HttpError(401, 'Not authenticated');
  // The user's custom roles come along in the same query (permissions, perks and badges need no further lookups).
  const user = await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, payload.sub);
  if (user?.banned_at) throw new HttpError(403, 'This account has been banned');
  if (!user || payload.tv !== (user.token_version ?? 0)) throw new HttpError(401, 'Not authenticated');
  c.set('user', user);
  await next();
};
/**
 * Staff gate for /api/admin: any owner, admin or mod, or anyone a custom role gives an admin permission. Loads the
 * caller's effective and base-role permissions once per request.
 */
export const requireStaff: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user || !hasConsoleAccess(user)) throw new HttpError(403, 'Admin only');
  const [perms, basePerms] = await Promise.all([permissionsFor(c.env, user), basePermissionsFor(c.env, user.role)]);
  c.set('perms', perms);
  c.set('basePerms', basePerms);
  await next();
};
/** Throws the 403 `{error, permission}` unless the caller holds `perm`. Use inside a handler for per-field checks. */
export function need(c: Ctx, perm: string) {
  if (!(c.get('perms') ?? []).includes(perm)) {
    throw new HttpError(403, 'You do not have permission to do that', { permission: perm });
  }
}
/** Route-level permission gate; put after requireStaff. */
export const requirePerm = (perm: string): MiddlewareHandler<AppEnv> => async (c, next) => {
  need(c, perm);
  await next();
};

/** Parse + validate JSON body (or query) with zod; 400 `{error:"path: message"}` like the Node server. */
export async function body<S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> {
  let raw: unknown = {};
  try { raw = await c.req.json(); } catch { raw = {}; }
  return parse(schema, raw ?? {}, 'body');
}
export function query<S extends z.ZodType>(c: Ctx, schema: S): z.infer<S> {
  return parse(schema, c.req.query(), 'query');
}
export function parse<S extends z.ZodType>(schema: S, value: unknown, part: string): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || part}: ${i.message}`);
  }
  return r.data;
}
/** Positive integer route param or 400. */
export function idParam(c: Ctx, name: string) {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `Invalid ${name}`);
  return n;
}

export async function requireMember(c: Ctx, convId: number) {
  const conv = await first<any>(c.env.DB, 'SELECT * FROM conversations WHERE id = ?', convId);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  const member = await first<any>(c.env.DB, 'SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', convId, c.get('user').id);
  if (!member) throw new HttpError(403, 'Not a member of this conversation');
  return { conv, member };
}
export function assertCanPost(user: UserRow) {
  if (user.suspended_until && user.suspended_until > Date.now()) {
    throw new HttpError(403, `Your account is suspended until ${new Date(user.suspended_until).toISOString()}`);
  }
}
export async function isBlockedBetween(c: Ctx, a: number, b: number) {
  return !!(await first(c.env.DB, 'SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', a, b, b, a));
}
/** Presence snapshot for this request (one hub RPC, cached on the context). */
export async function online(c: Ctx) {
  let s = c.get('online');
  if (!s) { s = await onlineSet(c.env); c.set('online', s); }
  return s;
}
/** Run work after the response (async moderation, fan-out) without blocking the client. */
export const later = (c: Ctx, p: Promise<unknown>) => {
  try { c.executionCtx.waitUntil(p.catch((e) => console.warn('[later]', e?.message))); } catch { void p; }
};
