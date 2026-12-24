// Big staff actions that wait for the owner. The owner picks which kinds (setting owner_approval, off by default). A
// matching request by anyone else is not carried out: it is stored in staff_requests and the owner gets it to decide.
// Saying yes runs the very same request again as the person who made it, so every normal rule (powers, rank, limits,
// reasons) is checked at that moment, not just when it was asked for.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, UserRow } from './env';
import { all, first, now, run } from './db';
import { HttpError, later, need, type Ctx } from './http';
import { emitToUser } from './hub';
import { getAllSettings } from './settings';
import { signToken } from './security';
import { canActOn } from './permissions';
import { crCol } from './custom-roles';

export const APPROVAL_KINDS = ['ban', 'role', 'delete', 'purge', 'site'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const REQUEST_TTL_MS = 7 * 86_400_000;
const MAX_WAITING = 20;
const ROLE_NAME: Record<string, string> = { admin: 'admin', mod: 'mod', trial: 'trial mod', user: 'member' };

interface Hit { kind: ApprovalKind; perm: string; users?: number[]; conv?: number; say: (who: string) => string; reason?: string }
const ids = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200) : []);

const SITE_SETTINGS = new Set(['maintenance_mode', 'chats_frozen', 'dms_locked', 'registration_mode', 'registration_open']);
/** Which kind of big action a request is, or null. Paths are the ones under /api/admin. */
function classify(method: string, path: string, b: any): Hit | null {
  const p = path.replace(/^\/api\/admin/, '').replace(/\/$/, '');
  let m: RegExpMatchArray | null;
  if ((m = p.match(/^\/users\/(\d+)$/))) {
    const users = [Number(m[1])];
    if (method === 'DELETE') return { kind: 'delete', perm: 'delete_users', users, say: (w) => `delete ${w}'s account`, reason: b.reason };
    if (method === 'PATCH' && b.role !== undefined) return { kind: 'role', perm: 'manage_roles', users, say: (w) => `make ${w} a ${ROLE_NAME[b.role] ?? 'member'}`, reason: b.reason };
    if (method === 'PATCH' && b.banned === true) return { kind: 'ban', perm: 'ban_users', users, say: (w) => `ban ${w}`, reason: b.reason ?? b.banReason };
  }
  if (method === 'POST' && (m = p.match(/^\/x\/deleted\/(\d+)\/erase$/))) return { kind: 'delete', perm: 'delete_users', users: [Number(m[1])], say: (w) => `erase ${w}'s account for good` };
  if (method === 'POST' && p === '/users/bulk' && b.action === 'ban') return { kind: 'ban', perm: 'ban_users', users: ids(b.ids), say: (w) => `ban ${w}`, reason: b.reason };
  if (method === 'POST' && (m = p.match(/^\/x\/users\/(\d+)\/sanction$/)) && b.kind === 'ban') return { kind: 'ban', perm: 'ban_users', users: [Number(m[1])], say: (w) => `ban ${w}${b.minutes ? ` for ${span(b.minutes)}` : ''}`, reason: b.reason };
  if (method === 'POST' && p === '/x/bulk' && b.action === 'role') return { kind: 'role', perm: 'manage_roles', users: ids(b.userIds), say: (w) => `make ${w} a ${ROLE_NAME[b.role] ?? 'member'}` };
  if (method === 'POST' && p === '/x/bulk' && b.action === 'purge') return { kind: 'purge', perm: 'hide_messages', users: ids(b.userIds), say: (w) => `hide the last ${Number(b.n) || 50} messages from ${w}` };
  if (method === 'PATCH' && p === '/x/site') return { kind: 'site', perm: 'site_control', say: () => siteText(b) };
  if (method === 'PATCH' && p === '/settings' && Object.keys(b).some((k) => SITE_SETTINGS.has(k))) {
    // Kept apart from the other settings, which can include keys that must never be stored in a request.
    if (Object.keys(b).some((k) => !SITE_SETTINGS.has(k))) throw new HttpError(400, 'Change the site switches on their own: they wait for the owner');
    return { kind: 'site', perm: 'manage_settings', say: () => Object.entries(b).map(([k, v]) => `set ${k.replace(/_/g, ' ')} to ${v === true ? 'on' : v === false ? 'off' : v}`).join(', ') };
  }
  if (method === 'DELETE' && (m = p.match(/^\/conversations\/(\d+)$/))) return { kind: 'delete', perm: 'manage_settings', conv: Number(m[1]), say: (w) => `delete ${w}`, reason: b.reason };
  return null;
}
const span = (min: number) => (min % 1440 === 0 ? `${min / 1440} day${min === 1440 ? '' : 's'}` : min % 60 === 0 ? `${min / 60} hour${min === 60 ? '' : 's'}` : `${min} minutes`);
function siteText(b: any) {
  if (b.lockdown === 'resting') return 'put the site to rest';
  if (b.lockdown === 'staff-only') return 'limit the site to staff';
  if (b.lockdown === 'off') return 'open the site again';
  const k = Object.entries(b.killSwitches ?? {}).map(([name, off]) => `${off ? 'turn off' : 'turn on'} ${name}`);
  return k.length ? k.join(', ') : 'change the emergency switches';
}

// Requests the owner said yes to. Held by identity, so nothing a client sends can claim it.
const approved = new WeakSet<Request>();

export const approvalGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const me = c.get('user');
  if (c.req.method === 'GET' || me.role === 'owner' || approved.has(c.req.raw)) return next();
  const s = await getAllSettings(c.env);
  const kinds = Array.isArray(s.owner_approval) ? s.owner_approval : [];
  if (!kinds.length) return next();
  let b: any = {};
  try { b = (await c.req.json()) ?? {}; } catch { b = {}; }
  const hit = classify(c.req.method, c.req.path, b);
  if (!hit || !kinds.includes(hit.kind)) return next();
  if (hit.kind === 'delete' && hit.users && s.safety_owner_only_delete) return next(); // refused outright, as before
  await queue(c, hit, b);
  throw new HttpError(403, 'Sent to the owner. It happens when they say yes.', { pending: true });
};

async function queue(c: Ctx, hit: Hit, b: unknown) {
  const env = c.env; const me = c.get('user'); const db = env.DB;
  need(c, hit.perm);
  let who = '';
  if (hit.users) {
    if (!hit.users.length) throw new HttpError(400, 'Pick at least one person');
    const people = await all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(hit.users));
    if (!people.length) throw new HttpError(404, 'User not found');
    if (people.some((p) => !canActOn(me, p, hit.perm, c.get('basePerms')))) throw new HttpError(403, 'You cannot act on this account');
    who = people.length === 1 ? `${people[0].display_name} (@${people[0].username})` : `${people.length} people`;
  } else if (hit.conv) {
    const conv = await first<any>(db, 'SELECT name, type FROM conversations WHERE id = ?', hit.conv);
    if (!conv) throw new HttpError(404, 'Conversation not found');
    who = conv.name ? `the group "${conv.name}"` : `chat #${hit.conv}`;
  }
  const url = new URL(c.req.url);
  const t = now();
  const body = JSON.stringify(b);
  if (body.length > 20_000) throw new HttpError(400, 'Too many at once');
  const path = url.pathname + url.search;
  const w = await first<{ n: number; same: number }>(db, `SELECT COUNT(*) AS n, COALESCE(SUM(path = ? AND body = ?), 0) AS same
    FROM staff_requests WHERE status = 'waiting' AND actor_id = ? AND created_at > ?`, path, body, me.id, t - REQUEST_TTL_MS);
  if (w?.same) throw new HttpError(409, 'You already asked for that. The owner has not answered yet.', { pending: true });
  if ((w?.n ?? 0) >= MAX_WAITING) throw new HttpError(429, 'You have a lot waiting for the owner already');
  const label = hit.say(who).slice(0, 300);
  await run(db, 'INSERT INTO staff_requests (actor_id, kind, label, reason, method, path, body, created_at) VALUES (?,?,?,?,?,?,?,?)',
    me.id, hit.kind, label, String(hit.reason ?? '').slice(0, 500), c.req.method, path, body, t);
  later(c, (async () => {
    const owner = await first<{ id: number }>(db, "SELECT id FROM users WHERE role = 'owner' LIMIT 1");
    if (owner) await emitToUser(env, owner.id, 'staff:request', { by: { id: me.id, displayName: me.display_name }, label });
  })());
}

type Fetcher2 = (req: Request, env: any, ctx: any) => Response | Promise<Response>;
let appFetch: Fetcher2 | null = null;
/** index.ts hands over the finished app, so an approved request goes through all of it. */
export const setApprovalApp = (f: Fetcher2) => { appFetch = f; };

/** Carries out an approved request as the person who asked. Returns what the route answered. */
export async function runApproved(c: Ctx, row: any): Promise<{ ok: boolean; error?: string }> {
  const actor = await first<UserRow>(c.env.DB, 'SELECT id, token_version FROM users WHERE id = ?', row.actor_id);
  if (!actor || !appFetch) return { ok: false, error: 'The person who asked no longer has an account' };
  const req = new Request(new URL(row.path, c.req.url), {
    method: row.method, headers: { authorization: `Bearer ${await signToken(c.env, actor.id, actor.token_version ?? 0)}`, 'content-type': 'application/json' }, body: row.body || '{}',
  });
  approved.add(req);
  let ctx: any; try { ctx = c.executionCtx; } catch { ctx = undefined; }
  const res = await appFetch(req, c.env, ctx);
  if (res.ok) return { ok: true };
  const e = (await res.json().catch(() => null)) as { error?: string } | null;
  return { ok: false, error: e?.error ?? `Failed (${res.status})` };
}
