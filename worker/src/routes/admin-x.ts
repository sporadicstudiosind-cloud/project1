// 1.5 admin API. Mounted at /api/admin/x by index.ts (before the 1.4 admin router). Same auth, hierarchy (canActOn) and
// audit helpers as routes/admin.ts. Mute/ban reuse the 1.4 columns, announcements reuse routes/announcements.ts.
import { itemOf } from '../cosmetics';
import { EFFECT_PRICES, grantCredits, setWealthTag, type Effect } from '../referrals';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, UserRow } from '../env';
import { all, batch, first, now, stmt } from '../db';
import { body, query, idParam, HttpError, later, need, requirePerm, requireAuth, requireStaff, online, type Ctx } from '../http';
import { hub, emitToUser, emitToUsers, emitConversationRefresh } from '../hub';
import { toPublicUser, toMe, serializeMessages, serializeConversations } from '../serialize';
import { audit, permissionsFor, rolePermissionsOf } from '../settings';
import { assignableRoles, canActOn, canViewStaffInfo, effectivePermissions, isSiteAdmin, rankOf, ROLES } from '../permissions';
import { crCol } from '../custom-roles';
import { cached } from '../kv-cache';
import { targetLabeler } from './admin';
import { announcementAdminRoutes } from './announcements';
import { applySanction, revokeSanction, sanctionsOf, DAY, type SanctionKind } from '../sanctions';
import {
  DEFAULT_ROWS_CAP, FEATURES, getSite, getUsage, nextUtcMidnight, normalizeSite, saveSite, forgetUsage,
} from '../site-control';

const r = new Hono<AppEnv>();
r.use('*', requireAuth, requireStaff);

const userRow = (db: D1Database, id: number) => first<UserRow>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id);
const iso = (v: string | number | undefined) => (v === undefined || v === '' ? undefined : /^\d+$/.test(String(v)) ? Number(v) : Date.parse(String(v)));

/** Loads :id and applies the hierarchy for `perm` (strictly higher rank, or the owner on anyone but themselves). */
async function actTarget(c: Ctx, perm: string) {
  const id = idParam(c, 'id');
  const target = await userRow(c.env.DB, id);
  if (!target) throw new HttpError(404, 'User not found');
  const me = c.get('user');
  if (id === me.id) throw new HttpError(400, 'You cannot do that to yourself');
  if (!canActOn(me, target, perm, c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this account');
  return target;
}
/** Read access to a person's staff-side data (timeline, alts). */
async function viewTarget(c: Ctx) {
  const id = idParam(c, 'id');
  const target = await userRow(c.env.DB, id);
  if (!target) throw new HttpError(404, 'User not found');
  if (!canViewStaffInfo(c.get('user'), target)) throw new HttpError(403, 'You cannot view this account');
  return target;
}

// ---------- next access (owner only) ----------
r.post('/users/:id/next-access', async (c) => {
  const me = c.get('user');
  if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
  const { enabled } = await body(c, z.strictObject({ enabled: z.boolean() }));
  const id = idParam(c, 'id');
  const res = await c.env.DB.prepare('UPDATE users SET next_access = ? WHERE id = ?').bind(enabled ? 1 : 0, id).run();
  if (!res.meta.changes) throw new HttpError(404, 'User not found');
  await audit(c.env, me.id, enabled ? 'user.next_access_on' : 'user.next_access_off', 'user', id, {});
  const [u, on] = await Promise.all([userRow(c.env.DB, id), online(c)]);
  later(c, (async () => emitToUser(c.env, id, 'account:updated', toMe(u!, on, await permissionsFor(c.env, u!))))());
  return c.json({ user: toPublicUser(u, on, { reveal: true }) });
});

// ---------- profile picture effects (owner only) ----------
export const PFP_EFFECTS = Object.keys(EFFECT_PRICES) as [Effect, ...Effect[]];
r.post('/users/:id/pfp-effect', async (c) => {
  const me = c.get('user');
  if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
  const { effect } = await body(c, z.strictObject({ effect: z.enum(PFP_EFFECTS).nullable() }));
  const id = idParam(c, 'id');
  const res = await c.env.DB.prepare('UPDATE users SET pfp_effect = ? WHERE id = ?').bind(effect, id).run();
  if (!res.meta.changes) throw new HttpError(404, 'User not found');
  await audit(c.env, me.id, effect ? 'user.pfp_effect_on' : 'user.pfp_effect_off', 'user', id, effect ? { effect } : {});
  const [u, on] = await Promise.all([userRow(c.env.DB, id), online(c)]);
  later(c, (async () => emitToUser(c.env, id, 'account:updated', toMe(u!, on, await permissionsFor(c.env, u!))))());
  return c.json({ user: toPublicUser(u, on, { reveal: true }) });
});

// ---------- credits (owner only): give some, or take some back with a negative amount ----------
r.post('/users/:id/credits', async (c) => {
  const me = c.get('user');
  if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
  const { amount } = await body(c, z.strictObject({ amount: z.number().int().min(-1e10).max(1e10).refine((n) => n !== 0) }));
  const id = idParam(c, 'id');
  if (!(await userRow(c.env.DB, id))) throw new HttpError(404, 'User not found');
  const credits = await grantCredits(c.env, id, amount);
  if (credits === null) throw new HttpError(400, 'They do not have that many credits');
  await audit(c.env, me.id, 'user.credits', 'user', id, { amount });
  if (amount > 0) later(c, emitToUser(c.env, id, 'referral:update', { kind: 'grant', name: '', credits: amount }));
  return c.json({ credits });
});

// ---------- wealth tags (owner only): give one to anyone, or take it away ----------
r.post('/users/:id/tag', async (c) => {
  const me = c.get('user');
  if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
  const { tag, on } = await body(c, z.strictObject({ tag: z.string().max(8), on: z.boolean() }));
  const item = itemOf('tag', tag);
  if (!item) throw new HttpError(400, 'Unknown tag');
  const id = idParam(c, 'id');
  if (!(await userRow(c.env.DB, id))) throw new HttpError(404, 'User not found');
  await setWealthTag(c.env, id, tag, on);
  await audit(c.env, me.id, on ? 'user.tag_on' : 'user.tag_off', 'user', id, { tag: item.name });
  const [u, live] = await Promise.all([userRow(c.env.DB, id), online(c)]);
  later(c, (async () => emitToUser(c.env, id, 'account:updated', toMe(u!, live, await permissionsFor(c.env, u!))))());
  return c.json({ ok: true });
});

// ---------- sanctions ----------
const KIND_PERM: Record<SanctionKind, string> = { warn: 'issue_warnings', mute: 'mute_users', ban: 'ban_users', limit: 'suspend_users' };
const sanctionSchema = z.strictObject({
  kind: z.enum(['mute', 'ban', 'warn', 'limit']),
  minutes: z.number().int().min(1).max(525_600).optional(),
  reason: z.string().trim().min(3).max(500),
  limit: z.enum(['slow', 'readonly', 'nomedia']).optional(),
});

r.post('/users/:id/sanction', async (c) => {
  const b = await body(c, sanctionSchema);
  need(c, KIND_PERM[b.kind]);
  const target = await actTarget(c, KIND_PERM[b.kind]);
  const me = c.get('user');
  if (b.kind === 'mute') {
    if (!b.minutes) throw new HttpError(400, 'A mute needs a length in minutes');
    if (!isSiteAdmin(me.role) && b.minutes > 1440) throw new HttpError(403, 'Mods can mute for at most 1 day');
  }
  if (b.kind === 'limit' && !b.limit) throw new HttpError(400, 'A limit needs a mode: slow, readonly or nomedia');
  const res = await applySanction(c.env, me.id, target.id, b);
  const { sanctions, strikes } = await sanctionsOf(c.env, target.id);
  later(c, pushAccount(c, target.id));
  return c.json({ sanction: sanctions.find((s) => s.id === res.sid) ?? null, escalated: res.escalated, sanctions, strikes }, 201);
});

r.delete('/users/:id/sanction/:sid', async (c) => {
  const sid = idParam(c, 'sid');
  const row = await first<{ kind: SanctionKind; user_id: number }>(c.env.DB, 'SELECT kind, user_id FROM sanctions WHERE id = ?', sid);
  if (!row || row.user_id !== idParam(c, 'id')) throw new HttpError(404, 'Sanction not found');
  need(c, KIND_PERM[row.kind]);
  await actTarget(c, KIND_PERM[row.kind]);
  if (!(await revokeSanction(c.env, c.get('user').id, sid, row.user_id))) throw new HttpError(409, 'Already ended');
  later(c, pushAccount(c, row.user_id));
  return c.json({ ok: true, ...(await sanctionsOf(c.env, row.user_id)) });
});

r.get('/users/:id/sanctions', async (c) => {
  if (!['issue_warnings', 'mute_users', 'ban_users', 'suspend_users', 'view_timeline', 'view_users'].some((k) => c.get('perms').includes(k))) need(c, 'view_timeline');
  const t = await viewTarget(c);
  return c.json(await sanctionsOf(c.env, t.id));
});

async function pushAccount(c: Ctx, uid: number) {
  const u = await userRow(c.env.DB, uid);
  if (u) await emitToUser(c.env, uid, 'account:updated', toMe(u, await online(c), await permissionsFor(c.env, u)));
}

// ---------- timeline ----------
// Messages, deletes, edits, renames and audit entries about one user, merged newest first. Each source is its own
// indexed query capped at 50; `cursor` is the created_at of the last event of the previous page.
r.get('/users/:id/timeline', requirePerm('view_timeline'), async (c) => {
  const { cursor } = query(c, z.object({ cursor: z.string().optional() }));
  const target = await viewTarget(c);
  const before = iso(cursor) ?? Number.MAX_SAFE_INTEGER;
  const db = c.env.DB;
  const [msgs, edits, auditRows] = await Promise.all([
    all<any>(db, `SELECT m.id, m.conversation_id, m.created_at, m.deleted_at, m.hidden_at, CASE WHEN cv.type = 'dm' OR cv.global_kind IS 'court' THEN NULL ELSE substr(m.body, 1, 200) END AS body, CASE WHEN cv.global_kind IS 'court' THEN 'dm' ELSE cv.type END AS ctype
      FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
      WHERE m.user_id = ? AND m.kind = 'user' AND m.created_at < ? ORDER BY m.created_at DESC LIMIT 50`, target.id, before),
    all<any>(db, `SELECT e.id, e.message_id, e.edited_at, CASE WHEN cv.type = 'dm' OR cv.global_kind IS 'court' THEN NULL ELSE substr(e.body, 1, 200) END AS body, m.conversation_id
      FROM message_edits e JOIN messages m ON m.id = e.message_id JOIN conversations cv ON cv.id = m.conversation_id
      WHERE e.editor_id = ? AND e.edited_at < ? ORDER BY e.edited_at DESC LIMIT 50`, target.id, before),
    all<any>(db, `SELECT a.id, a.action, a.details, a.created_at, a.admin_id, u.display_name AS admin_name FROM audit_log a LEFT JOIN users u ON u.id = a.admin_id
      WHERE a.target_type = 'user' AND a.target_id = ? AND a.created_at < ? ORDER BY a.created_at DESC LIMIT 50`, target.id, before),
  ]);
  const ev: { type: string; at: number; [k: string]: unknown }[] = [];
  for (const m of msgs) {
    ev.push({ type: 'message', at: m.created_at, messageId: m.id, conversationId: m.conversation_id, body: m.body, hidden: m.hidden_at != null, private: m.ctype === 'dm' });
    if (m.deleted_at != null && m.deleted_at < before) ev.push({ type: 'delete', at: m.deleted_at, messageId: m.id, conversationId: m.conversation_id });
  }
  for (const e of edits) ev.push({ type: 'edit', at: e.edited_at, messageId: e.message_id, conversationId: e.conversation_id, previousBody: e.body });
  for (const a of auditRows) {
    let d: any = {}; try { d = JSON.parse(a.details); } catch { /* keep {} */ }
    const rename = a.action === 'user.edit' && (d.changes?.displayName || d.changes?.username);
    ev.push({ type: rename ? 'rename' : 'audit', at: a.created_at, auditId: a.id, action: a.action, details: d, admin: a.admin_id != null ? { id: a.admin_id, name: a.admin_name ?? '' } : null });
  }
  ev.sort((x, y) => y.at - x.at);
  const events = ev.slice(0, 50);
  // A full page from any source means older events may remain.
  const more = ev.length > 50 || msgs.length === 50 || edits.length === 50 || auditRows.length === 50;
  return c.json({ events, nextCursor: more && events.length ? String(events[events.length - 1].at) : null });
});

// ---------- alts ----------
// Only what 1.4 already stores: device_links (SHA-256 of the random sc_dev cookie id, per account). No IPs are kept.
r.get('/users/:id/alts', requirePerm('view_alts'), async (c) => {
  const me = c.get('user');
  if (!isSiteAdmin(me.role)) throw new HttpError(403, 'Owner and admins only');
  const target = await viewTarget(c);
  const db = c.env.DB;
  await audit(c.env, me.id, 'user.alts_view', 'user', target.id, {});
  const has = await first(db, 'SELECT 1 AS x FROM device_links WHERE user_id = ? LIMIT 1', target.id);
  if (!has) return c.json({ alts: [], note: 'no device data' });
  const rows = await all<any>(db, `SELECT o.user_id AS id, COUNT(*) AS shared, MAX(o.last_seen) AS lastSeen, MAX(o.exempt) AS exempt
    FROM device_links t JOIN device_links o ON o.device_hash = t.device_hash AND o.user_id != t.user_id
    WHERE t.user_id = ? GROUP BY o.user_id ORDER BY lastSeen DESC LIMIT 50`, target.id);
  if (!rows.length) return c.json({ alts: [] });
  const users = await all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(rows.map((x) => x.id)));
  const on = await online(c);
  const byId = new Map(users.map((u) => [u.id, u]));
  return c.json({
    alts: rows.filter((x) => byId.has(x.id)).map((x) => {
      const u = byId.get(x.id);
      return { user: toPublicUser(u, on, { reveal: true }), sharedDevices: Number(x.shared), lastSeen: x.lastSeen, banned: u.banned_at != null, via: 'device' };
    }),
  });
});

// ---------- bulk ----------
const bulkSchema = z.strictObject({
  action: z.enum(['purge', 'role']),
  userIds: z.array(z.number().int().positive()).min(1).max(50),
  n: z.number().int().min(1).max(200).optional(),
  role: z.enum(ROLES).optional(),
});
r.post('/bulk', requirePerm('bulk_actions'), async (c) => {
  const b = await body(c, bulkSchema);
  const env = c.env; const db = env.DB; const me = c.get('user');
  const ids = [...new Set(b.userIds)];
  if (ids.includes(me.id)) throw new HttpError(400, 'You cannot include yourself');
  const perm = b.action === 'role' ? 'manage_roles' : 'hide_messages';
  need(c, perm);
  const targets = await all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
  if (targets.length !== ids.length) throw new HttpError(404, 'Some users were not found');
  for (const t of targets) if (!canActOn(me, t, perm, c.get('basePerms'))) throw new HttpError(403, 'You cannot act on one of these accounts');
  const t = now();
  const audits = (action: string, details: (u: any) => unknown) => targets.map((u) =>
    stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', me.id, action, 'user', u.id, JSON.stringify({ ...(details(u) as object), bulk: true }), t));

  if (b.action === 'role') {
    if (!b.role) throw new HttpError(400, 'role is required');
    if (!assignableRoles(me.role).includes(b.role)) throw new HttpError(403, 'You cannot assign that role');
    const changing = targets.filter((u) => u.role !== b.role);
    await batch(db, [
      stmt(db, 'UPDATE users SET role = ? WHERE id IN (SELECT value FROM json_each(?))', b.role, JSON.stringify(changing.map((u) => u.id))),
      ...changing.map((u) => stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', me.id, 'user.role', 'user', u.id, JSON.stringify({ from: u.role, to: b.role, bulk: true }), t)),
    ]);
    later(c, (async () => {
      const [fresh, rp, on] = await Promise.all([
        all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(changing.map((u) => u.id))), rolePermissionsOf(env), online(c),
      ]);
      const perUser: Record<number, unknown> = {}; const staff: Record<number, boolean> = {};
      for (const u of fresh) { const p = effectivePermissions(u.role, rp, u); perUser[u.id] = toMe(u, on, p); staff[u.id] = p.includes('review_flags'); }
      await emitToUsers(env, fresh.map((u) => u.id), 'account:updated', null, perUser);
      await hub(env).setStaff(staff).catch(() => { /* ignore */ });
    })());
    return c.json({ ok: true, changed: changing.length });
  }

  // purge: hides each user's newest n messages (reversible, kept for review), like the 1.4 hide action.
  const n = b.n ?? 50;
  const convs = await all<{ conversation_id: number }>(db, `SELECT DISTINCT conversation_id FROM messages WHERE id IN (
      SELECT m.id FROM messages m WHERE m.user_id IN (SELECT value FROM json_each(?)) AND m.kind = 'user' AND m.hidden_at IS NULL AND m.deleted_at IS NULL
      ORDER BY m.id DESC LIMIT ?)`, JSON.stringify(ids), n * ids.length);
  const hid = await batch(db, [
    ...ids.map((id) => stmt(db, `UPDATE messages SET hidden_at = ? WHERE id IN (
      SELECT id FROM messages WHERE user_id = ? AND kind = 'user' AND hidden_at IS NULL AND deleted_at IS NULL ORDER BY id DESC LIMIT ?)`, t, id, n)),
    ...audits('messages.purge', () => ({ n })),
  ]);
  const hidden = hid.slice(0, ids.length).reduce((s: number, x: any) => s + Number(x?.meta?.changes ?? 0), 0);
  later(c, emitConversationRefresh(env, convs.map((x) => x.conversation_id)).catch(() => 0));
  return c.json({ ok: true, hidden });
});

// ---------- site control ----------
const siteSchema = z.strictObject({
  lockdown: z.enum(['off', 'staff-only', 'resting']).optional(),
  restingMessage: z.string().trim().max(300).optional(),
  killSwitches: z.record(z.enum(FEATURES), z.boolean()).optional(),
  dbBudget: z.strictObject({
    dailyRowsCap: z.number().int().min(1).max(1e9).nullable().optional(),
    autoDisableAt: z.number().int().min(1).max(100).nullable().optional(),
  }).optional(),
});
r.get('/site', requirePerm('site_control'), async (c) => c.json(await getSite(c.env)));
r.patch('/site', requirePerm('site_control'), async (c) => {
  const b = await body(c, siteSchema);
  const cur = await getSite(c.env);
  const next = normalizeSite({
    ...cur, ...b,
    killSwitches: { ...cur.killSwitches, ...(b.killSwitches ?? {}) },
    dbBudget: { ...cur.dbBudget, ...(b.dbBudget ?? {}) },
  });
  await saveSite(c.env, next);
  await forgetUsage(c.env);
  await audit(c.env, c.get('user').id, 'site.update', 'settings', null, { before: cur, after: next });
  if (next.lockdown !== cur.lockdown) later(c, hub(c.env).broadcast('site:lockdown', { lockdown: next.lockdown }).catch(() => { /* ignore */ }));
  return c.json(next);
});

// ---------- usage ----------
r.get('/usage', requirePerm('view_usage'), async (c) => {
  const site = await getSite(c.env);
  return c.json(await getUsage(c.env, site.dbBudget.dailyRowsCap ?? DEFAULT_ROWS_CAP));
});

// ---------- live ----------
r.get('/live', requirePerm('view_dashboard'), async (c) => {
  const db = c.env.DB;
  const v = await cached(db, 'x:live', 30_000, async () => {
    const t = now();
    const [stats, act] = await Promise.all([
      hub(c.env).stats().catch(() => null),
      first<{ n: number; chats: number }>(db, "SELECT COUNT(*) AS n, COUNT(DISTINCT conversation_id) AS chats FROM messages WHERE created_at > ? AND kind = 'user'", t - 5 * 60_000),
    ]);
    return { online: stats?.onlineUsers ?? 0, activeChats: Number(act?.chats ?? 0), msgsPerMin: Math.round((Number(act?.n ?? 0) / 5) * 10) / 10 };
  });
  return c.json(v);
});

// ---------- audit + undo ----------
const auditQuery = z.object({
  actor: z.preprocess((x) => (x === '' ? undefined : x), z.string().max(80).optional()), // an id, or part of a name / @username
  action: z.string().max(80).optional(),
  from: z.string().optional(), to: z.string().optional(),
  cursor: z.preprocess((x) => (x === '' ? undefined : x), z.coerce.number().int().positive().optional()),
});
const REVERSIBLE = new Set(['user.role', 'user.verified', 'user.unverified', 'sanction.add', 'message.hide']);
r.get('/audit', requirePerm('view_audit'), async (c) => {
  const q = query(c, auditQuery);
  const where: string[] = []; const p: unknown[] = [];
  if (q.actor) {
    const a = q.actor.trim().replace(/^@/, '');
    if (/^\d+$/.test(a)) { where.push('a.admin_id = ?'); p.push(Number(a)); }
    else if (/^system$/i.test(a)) where.push('a.admin_id IS NULL');
    else { where.push("(u.display_name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')"); const like = `%${a.replace(/[\\%_]/g, (m) => '\\' + m)}%`; p.push(like, like); }
  }
  // "ban" finds user.ban, user.unban, ... ; words match the dotted action names ("next access" finds user.next_access_on).
  if (q.action) { where.push('a.action LIKE ?'); p.push(`%${q.action.trim().replace(/[\s.]+/g, '_').replace(/%/g, '')}%`); }
  const from = iso(q.from); const to = iso(q.to);
  if (from != null) { where.push('a.created_at >= ?'); p.push(from); }
  if (to != null) { where.push('a.created_at <= ?'); p.push(to); }
  if (q.cursor) { where.push('a.id < ?'); p.push(q.cursor); }
  const rows = await all<any>(c.env.DB, `SELECT a.*, u.display_name AS admin_name FROM audit_log a LEFT JOIN users u ON u.id = a.admin_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 51`, ...p);
  const page = rows.slice(0, 50);
  const label = await targetLabeler(c.env.DB, page);
  const next = rows.length > 50 ? page[page.length - 1].id : null;
  return c.json({
    entries: page.map((x) => {
      let details: Record<string, unknown> = {}; try { details = JSON.parse(x.details) ?? {}; } catch { /* keep {} */ }
      const who = x.admin_id != null ? { id: x.admin_id, displayName: x.admin_name || `User #${x.admin_id}` } : null;
      return { id: x.id, actor: who, admin: who, action: x.action,
        target: x.target_type ? { type: x.target_type, id: x.target_id ?? null, label: label(x) } : null,
        reason: typeof details.reason === 'string' ? details.reason : null,
        targetType: x.target_type ?? null, targetId: x.target_id ?? null, details, createdAt: x.created_at, reversible: REVERSIBLE.has(x.action) };
    }),
    next, nextCursor: next,
  });
});

r.post('/audit/:id/undo', requirePerm('undo_audit'), async (c) => {
  const env = c.env; const db = env.DB; const me = c.get('user');
  const id = idParam(c, 'id');
  const row = await first<any>(db, 'SELECT * FROM audit_log WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Audit entry not found');
  if (!REVERSIBLE.has(row.action)) throw new HttpError(400, 'This action cannot be undone');
  if (await first(db, "SELECT 1 AS x FROM audit_log WHERE action = 'audit.undo' AND target_type = 'audit' AND target_id = ? LIMIT 1", id)) throw new HttpError(409, 'Already undone');
  let d: any = {}; try { d = JSON.parse(row.details); } catch { /* keep {} */ }
  const t = now();
  const done = () => audit(env, me.id, 'audit.undo', 'audit', id, { action: row.action, targetType: row.target_type, targetId: row.target_id });

  if (row.action === 'message.hide') {
    need(c, 'hide_messages');
    const m = await first<any>(db, 'SELECT user_id, conversation_id FROM messages WHERE id = ?', row.target_id);
    if (!m) throw new HttpError(400, 'The message no longer exists');
    const author = m.user_id != null ? await userRow(db, m.user_id) : null;
    if (author && author.id !== me.id && !canActOn(me, author, 'hide_messages', c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this account');
    await db.prepare('UPDATE messages SET hidden_at = NULL WHERE id = ?').bind(row.target_id).run();
    later(c, emitConversationRefresh(env, [m.conversation_id]).catch(() => 0));
    await done();
    return c.json({ ok: true });
  }

  const target = row.target_type === 'user' && row.target_id ? await userRow(db, row.target_id) : null;
  if (!target) throw new HttpError(400, 'The account no longer exists');

  if (row.action === 'user.verified' || row.action === 'user.unverified') {
    if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
    await db.prepare('UPDATE users SET verified_at = ? WHERE id = ?').bind(row.action === 'user.verified' ? null : t, target.id).run();
  } else if (row.action === 'user.role') {
    need(c, 'manage_roles');
    if (target.id === me.id) throw new HttpError(400, 'You cannot change your own role');
    if (!ROLES.includes(d.from)) throw new HttpError(400, 'Nothing to restore');
    if (target.role !== d.to) throw new HttpError(409, 'The role has changed since');
    if (!canActOn(me, target, 'manage_roles', c.get('basePerms')) || !assignableRoles(me.role).includes(d.from)) throw new HttpError(403, 'You cannot assign that role');
    await db.prepare('UPDATE users SET role = ? WHERE id = ?').bind(d.from, target.id).run();
    later(c, (async () => {
      const u = await userRow(db, target.id);
      if (!u) return;
      const p = await permissionsFor(env, u);
      await emitToUser(env, u.id, 'account:updated', toMe(u, await online(c), p));
      await hub(env).setStaff({ [u.id]: p.includes('review_flags') }).catch(() => { /* ignore */ });
    })());
  } else if (row.action === 'sanction.add') {
    const s = await first<{ kind: SanctionKind }>(db, 'SELECT kind FROM sanctions WHERE id = ?', d.sid);
    if (!s) throw new HttpError(400, 'The sanction no longer exists');
    const perm = KIND_PERM[s.kind];
    need(c, perm);
    if (target.id === me.id || !canActOn(me, target, perm, c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this account');
    if (!(await revokeSanction(env, me.id, d.sid, target.id))) throw new HttpError(409, 'Already ended');
    later(c, pushAccount(c, target.id));
  }
  await done();
  return c.json({ ok: true, rank: rankOf(target.role) });
});

// ---------- announcements (1.4 mechanism: table, banner setting, live push) ----------
r.get('/announcements', requirePerm('broadcast'), async (c) => {
  const rows = await all<any>(c.env.DB, `SELECT a.id, a.title, a.body, a.ask_reply, a.reply_prompt, a.created_at, a.author_id, u.display_name AS author_name,
      (SELECT COUNT(*) FROM announcement_replies x WHERE x.announcement_id = a.id) AS reply_count
    FROM announcements a LEFT JOIN users u ON u.id = a.author_id WHERE a.deleted_at IS NULL ORDER BY a.id DESC LIMIT 50`);
  return c.json({ announcements: rows.map((x) => ({ id: x.id, title: x.title, body: x.body, askReply: !!x.ask_reply, replyPrompt: x.reply_prompt ?? null,
    createdAt: x.created_at, author: x.author_id != null ? { id: x.author_id, name: x.author_name } : null, replyCount: x.reply_count })) });
});
r.route('/announcements', announcementAdminRoutes); // POST / and DELETE /:id (broadcast), exactly the 1.4 handlers

// ---------- impersonate (read-only snapshot) ----------
r.get('/impersonate/:id', requirePerm('impersonate_users'), async (c) => {
  const env = c.env; const db = env.DB; const me = c.get('user');
  const id = idParam(c, 'id');
  const u = await userRow(db, id);
  if (!u) throw new HttpError(404, 'User not found');
  if (me.role !== 'owner' && me.id !== u.id && !canActOn(me, u, 'impersonate_users', c.get('basePerms'))) throw new HttpError(403, 'You cannot view this account');
  await audit(env, me.id, 'user.impersonate_view', 'user', id, {});
  const on = await online(c);
  const mine = await all<{ conversation_id: number }>(db, 'SELECT conversation_id FROM conversation_members WHERE user_id = ?', id);
  const rows = await all<any>(db, `SELECT m.* FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
    WHERE m.deleted_at IS NULL ${rankOf(u.role) >= 1 ? '' : 'AND m.hidden_at IS NULL'} ORDER BY m.id DESC LIMIT 30`, id);
  const [conversations, recentMessages] = await Promise.all([
    serializeConversations(env, mine.map((x) => x.conversation_id), id, on),
    serializeMessages(env, rows, u, on),
  ]);
  // Public fields only: never the password hash, tokens or email.
  return c.json({
    user: { ...toPublicUser(u, on, { reveal: true }), createdAt: u.created_at, bannedAt: u.banned_at ?? null, suspendedUntil: u.suspended_until ?? null, strikes: u.strikes ?? 0 },
    conversations: conversations.sort((a: any, b: any) => b.updatedAt - a.updatedAt),
    recentMessages,
  });
});

export default r;
void DAY; void nextUtcMidnight;
