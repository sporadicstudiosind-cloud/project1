// The owner's own controls (mounted at /api/admin/x/owner; admin-x.ts already checked sign-in and staff access). Every
// route is owner-only: these are powers over staff and over the whole site, and none of them can be granted or lent.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, UserRow } from '../env';
import { all, batch, first, now, run, stmt } from '../db';
import { body, HttpError, idParam, later, online, type Ctx } from '../http';
import { emitConversationRefresh, emitToUser, emitToUsers, hub } from '../hub';
import { toMe, toPublicUser } from '../serialize';
import { audit, getAllSettings, rolePermissionsOf, setSetting } from '../settings';
import { effectivePermissions, isFrozen, isLendable, loansOf } from '../permissions';
import { crCol } from '../custom-roles';
import { APPROVAL_KINDS, REQUEST_TTL_MS, runApproved } from '../approvals';
import { REVERSIBLE, refreshTouched, undoEntry, undoneAmong, type Touched } from '../undo';
import { targetLabeler } from './admin';

const r = new Hono<AppEnv>();
r.use('*', async (c, next) => {
  if (c.get('user').role !== 'owner') throw new HttpError(403, 'Owner only');
  await next();
});

const DAY = 86_400_000;
const J = (ids: number[]) => JSON.stringify(ids);
const IN = '(SELECT value FROM json_each(?))';
const people = (db: D1Database, where: string, ...p: unknown[]) => all<UserRow>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.deleted_at IS NULL AND (${where})`, ...p);
async function one(c: Ctx) {
  const id = idParam(c, 'id');
  const [u] = await people(c.env.DB, 'u.id = ?', id);
  if (!u) throw new HttpError(404, 'User not found');
  if (u.role === 'owner') throw new HttpError(400, 'You cannot do that to yourself');
  return u;
}

/** Tells people their powers changed: their own screen updates at once, and live staff feeds stop or start. */
async function pushPowers(c: Ctx, ids: number[]) {
  if (!ids.length) return;
  const env = c.env;
  const [rows, rp, on] = await Promise.all([people(env.DB, `u.id IN ${IN}`, J(ids)), rolePermissionsOf(env), online(c)]);
  const perUser: Record<number, unknown> = {}; const staff: Record<number, boolean> = {};
  for (const u of rows) {
    const p = effectivePermissions(u.role, rp, u);
    perUser[u.id] = toMe(u, on, p);
    // Live feeds follow the lasting powers only: a loan ends by the clock, and nothing would switch the feed off then.
    staff[u.id] = effectivePermissions(u.role, rp, { ...u, lent_json: null }).includes('review_flags');
  }
  await emitToUsers(env, rows.map((u) => u.id), 'account:updated', null, perUser);
  await hub(env).setStaff(staff).catch(() => { /* ignore */ });
}

const card = (u: UserRow, on: Set<number>) => ({ ...toPublicUser(u, on, { reveal: true })!, frozenAt: isFrozen(u) ? u.powers_frozen_at : null, loans: loansOf(u) });
const requestOut = (x: any) => ({ id: x.id, kind: x.kind, label: x.label, reason: x.reason, status: x.status, result: x.result ?? null, createdAt: x.created_at, decidedAt: x.decided_at ?? null, by: { id: x.actor_id, displayName: x.display_name, username: x.username, avatarUrl: x.avatar_url ?? null, avatarColor: x.avatar_color } });

// ---------- everything the page needs, in four queries ----------
r.get('/', async (c) => {
  const db = c.env.DB; const t = now();
  const [s, staff, reqs, chats, exempt, on] = await Promise.all([
    getAllSettings(c.env),
    people(db, "u.role IN ('admin', 'mod', 'trial') OR u.lent_json IS NOT NULL OR u.powers_frozen_at IS NOT NULL OR u.id IN (SELECT user_id FROM user_custom_roles)"),
    all<any>(db, `SELECT q.*, u.display_name, u.username, u.avatar_url, u.avatar_color FROM staff_requests q JOIN users u ON u.id = q.actor_id
      WHERE (q.status = 'waiting' AND q.created_at > ?) OR q.decided_at > ? ORDER BY q.id DESC LIMIT 60`, t - REQUEST_TTL_MS, t - DAY),
    all<any>(db, 'SELECT id, name, type FROM conversations WHERE read_only = 1 LIMIT 100'),
    people(db, 'u.ai_exempt = 1'),
    online(c),
  ]);
  const rank: Record<string, number> = { admin: 0, mod: 1, trial: 2 };
  return c.json({
    approval: (s.owner_approval ?? []).filter((k) => (APPROVAL_KINDS as readonly string[]).includes(k)),
    staff: staff.filter((u) => u.role !== 'owner').sort((a, b) => (rank[a.role] ?? 3) - (rank[b.role] ?? 3) || a.id - b.id).map((u) => card(u, on)),
    waiting: reqs.filter((x) => x.status === 'waiting').map(requestOut),
    decided: reqs.filter((x) => x.status !== 'waiting').slice(0, 10).map(requestOut),
    readOnly: chats.map((x) => ({ id: x.id, name: x.name ?? `Direct message #${x.id}` })),
    aiExempt: exempt.map((u) => card(u, on)),
    onlineCount: on.size,
  });
});

// ---------- pause powers ----------
r.post('/users/:id/freeze', async (c) => {
  const { on } = await body(c, z.strictObject({ on: z.boolean() }));
  const u = await one(c);
  await batch(c.env.DB, [
    stmt(c.env.DB, 'UPDATE users SET powers_frozen_at = ? WHERE id = ?', on ? now() : null, u.id),
    stmt(c.env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', c.get('user').id, on ? 'staff.freeze' : 'staff.unfreeze', 'user', u.id, '{}', now()),
  ]);
  await pushPowers(c, [u.id]);
  return c.json({ ok: true, frozen: on });
});
/** The panic button: every staff member at once (and back). */
r.post('/freeze-all', async (c) => {
  const { on } = await body(c, z.strictObject({ on: z.boolean() }));
  const db = c.env.DB;
  const rows = await all<{ id: number }>(db, `SELECT id FROM users WHERE role != 'owner' AND powers_frozen_at IS ${on ? 'NULL' : 'NOT NULL'}
    AND (${on ? "role != 'user' OR lent_json IS NOT NULL OR id IN (SELECT user_id FROM user_custom_roles)" : '1'})`);
  const ids = rows.map((x) => x.id);
  if (ids.length) {
    await run(db, `UPDATE users SET powers_frozen_at = ? WHERE id IN ${IN}`, on ? now() : null, J(ids));
    await audit(c.env, c.get('user').id, on ? 'staff.freeze_all' : 'staff.unfreeze_all', 'site', null, { people: ids.length });
    await pushPowers(c, ids);
  }
  return c.json({ ok: true, changed: ids.length });
});

// ---------- skip the AI check ----------
r.post('/users/:id/ai-exempt', async (c) => {
  const { on } = await body(c, z.strictObject({ on: z.boolean() }));
  const u = await one(c);
  await batch(c.env.DB, [
    stmt(c.env.DB, 'UPDATE users SET ai_exempt = ? WHERE id = ?', on ? 1 : 0, u.id),
    // What they already sent leaves the queue too; flags they already have stay for someone to dismiss.
    ...(on ? [stmt(c.env.DB, "UPDATE messages SET moderation_status = 'skipped' WHERE moderation_status = 'pending' AND user_id = ?", u.id)] : []),
    stmt(c.env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', c.get('user').id, on ? 'user.ai_exempt_on' : 'user.ai_exempt_off', 'user', u.id, '{}', now()),
  ]);
  return c.json({ ok: true, on });
});

// ---------- lend a power ----------
r.post('/users/:id/lend', async (c) => {
  const { perm, minutes } = await body(c, z.strictObject({ perm: z.string().max(40), minutes: z.number().int().min(0).max(1440) }));
  if (!isLendable(perm)) throw new HttpError(400, 'That power cannot be lent');
  const u = await one(c);
  const t = now();
  const loans = loansOf({ ...u, powers_frozen_at: null }, t).filter((l) => l.perm !== perm);
  if (minutes) loans.push({ perm, until: t + minutes * 60_000 });
  await batch(c.env.DB, [
    stmt(c.env.DB, 'UPDATE users SET lent_json = ? WHERE id = ?', loans.length ? JSON.stringify(loans) : null, u.id),
    stmt(c.env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', c.get('user').id, minutes ? 'staff.lend' : 'staff.lend_end', 'user', u.id, JSON.stringify(minutes ? { power: perm, minutes } : { power: perm }), t),
  ]);
  await pushPowers(c, [u.id]);
  return c.json({ ok: true, loans });
});

// ---------- undo someone's day ----------
const dayRows = (c: Ctx, id: number, since: number) => all<any>(c.env.DB, `SELECT * FROM audit_log WHERE admin_id = ? AND created_at > ? AND action NOT IN ('audit.undo', 'view_conversation', 'conversation.spectate', 'user.impersonate_view') ORDER BY id DESC LIMIT 200`, id, since);
const detailsOf = (raw: string): Record<string, unknown> => { try { return JSON.parse(raw) ?? {}; } catch { return {}; } };
r.get('/users/:id/day', async (c) => {
  const id = idParam(c, 'id');
  const rows = await dayRows(c, id, now() - DAY);
  const [undone, label] = await Promise.all([undoneAmong(c.env.DB, rows.map((x) => x.id)), targetLabeler(c.env.DB, rows)]);
  return c.json({ entries: rows.map((x) => ({ id: x.id, action: x.action, details: detailsOf(x.details), target: x.target_type ? label(x) : null, createdAt: x.created_at, undoable: REVERSIBLE.has(x.action) && !undone.has(x.id), undone: undone.has(x.id) })) });
});
/** Undoes newest first, a few per call to stay inside the free plan's per-request query limit; the page asks again while `more`. */
const PER_CALL = 6;
r.post('/users/:id/undo-day', async (c) => {
  const { ids } = await body(c, z.strictObject({ ids: z.array(z.number().int().positive()).min(1).max(200) }));
  const uid = idParam(c, 'id');
  const wanted = new Set(ids);
  const rows = (await dayRows(c, uid, now() - DAY - 3_600_000)).filter((x) => wanted.has(x.id) && REVERSIBLE.has(x.action));
  const undone = await undoneAmong(c.env.DB, rows.map((x) => x.id));
  const todo = rows.filter((x) => !undone.has(x.id));
  const touched: Touched[] = []; const done: number[] = []; const skipped: { id: number; why: string }[] = [];
  for (const row of todo.slice(0, PER_CALL)) {
    try { touched.push(await undoEntry(c, row)); done.push(row.id); } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      skipped.push({ id: row.id, why: e.message });
    }
  }
  later(c, refreshTouched(c, touched));
  return c.json({ done, skipped, more: todo.length > PER_CALL });
});

// ---------- hide everything a person sent in the last day (reversible from the audit log) ----------
r.post('/users/:id/hide-day', async (c) => {
  const u = await one(c);
  const db = c.env.DB; const t = now();
  const convs = await all<{ conversation_id: number }>(db, "SELECT DISTINCT conversation_id FROM messages WHERE user_id = ? AND created_at > ? AND kind = 'user' AND hidden_at IS NULL AND deleted_at IS NULL", u.id, t - DAY);
  const [res] = await batch(db, [
    stmt(db, "UPDATE messages SET hidden_at = ? WHERE user_id = ? AND created_at > ? AND kind = 'user' AND hidden_at IS NULL AND deleted_at IS NULL", t, u.id, t - DAY),
    stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', c.get('user').id, 'messages.purge', 'user', u.id, JSON.stringify({ lastDay: true }), t),
  ]);
  later(c, emitConversationRefresh(c.env, convs.map((x) => x.conversation_id)).catch(() => 0));
  return c.json({ ok: true, hidden: Number((res as any)?.meta?.changes ?? 0) });
});

// ---------- approvals ----------
r.put('/approval', async (c) => {
  const { kinds } = await body(c, z.strictObject({ kinds: z.array(z.enum(APPROVAL_KINDS)).max(APPROVAL_KINDS.length) }));
  const list = [...new Set(kinds)];
  await setSetting(c.env, 'owner_approval', list);
  await audit(c.env, c.get('user').id, 'site.approval', 'site', null, { waitFor: list.join(', ') || 'nothing' });
  return c.json({ approval: list });
});
r.post('/requests/:id', async (c) => {
  const { ok } = await body(c, z.strictObject({ ok: z.boolean() }));
  const id = idParam(c, 'id'); const db = c.env.DB; const t = now();
  // Claimed first, so two quick clicks cannot run it twice.
  const row = await first<any>(db, "UPDATE staff_requests SET status = ?, decided_at = ? WHERE id = ? AND status = 'waiting' AND created_at > ? RETURNING *", ok ? 'approved' : 'refused', t, id, t - REQUEST_TTL_MS);
  if (!row) throw new HttpError(409, 'Already answered');
  const res = ok ? await runApproved(c, row) : { ok: true as const };
  if (!res.ok) await run(db, "UPDATE staff_requests SET status = 'failed', result = ? WHERE id = ?", String(res.error).slice(0, 300), id);
  await audit(c.env, c.get('user').id, ok ? 'staff.request_ok' : 'staff.request_no', 'user', row.actor_id, { request: row.label, ...(res.ok ? {} : { failed: res.error }) });
  later(c, emitToUser(c.env, row.actor_id, 'staff:answer', { label: row.label, ok, error: res.ok ? null : res.error }));
  return c.json({ ok: res.ok, error: res.ok ? null : res.error });
});

// ---------- read-only chats ----------
r.post('/chats/:id/read-only', async (c) => {
  const { on } = await body(c, z.strictObject({ on: z.boolean() }));
  const id = idParam(c, 'id'); const db = c.env.DB;
  const conv = await first<any>(db, 'SELECT id, is_global, read_only FROM conversations WHERE id = ?', id);
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (!!conv.read_only !== on) {
    await batch(db, [
      stmt(db, 'UPDATE conversations SET read_only = ? WHERE id = ?', on ? 1 : 0, id),
      stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', c.get('user').id, 'conversation.read_only', 'conversation', id, JSON.stringify({ on }), now()),
    ]);
    // Site-wide channels hold everyone, so their small notice goes to whoever is online instead of a member list.
    later(c, conv.is_global ? hub(c.env).broadcast('chat:read-only', { id, on }) : (async () => {
      const m = await all<{ user_id: number }>(db, 'SELECT user_id FROM conversation_members WHERE conversation_id = ?', id);
      await emitToUsers(c.env, m.map((x) => x.user_id), 'chat:read-only', { id, on });
    })());
  }
  return c.json({ ok: true, readOnly: on });
});

// ---------- fun: credits for everyone online, and a party on every screen ----------
r.post('/rain', async (c) => {
  const { amount } = await body(c, z.strictObject({ amount: z.number().int().min(1).max(1000) }));
  const me = c.get('user').id; const db = c.env.DB;
  const ids = [...await online(c)].filter((id) => id !== me);
  if (!ids.length) throw new HttpError(400, 'Nobody else is online right now');
  const t = now();
  await batch(db, [
    stmt(db, `INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) SELECT id, 'grant', ?, ?, ? FROM users WHERE banned_at IS NULL AND deleted_at IS NULL AND id IN ${IN}`, `rain-${crypto.randomUUID()}`, amount, t, J(ids)),
    stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)', me, 'site.rain', 'site', null, JSON.stringify({ amount, people: ids.length }), t),
  ]);
  later(c, hub(c.env).broadcast('site:party', { kind: 'rain', amount }));
  return c.json({ ok: true, people: ids.length });
});
export const PARTY = ['confetti', 'fireworks', 'hearts', 'snow'] as const;
r.post('/party', async (c) => {
  const { kind } = await body(c, z.strictObject({ kind: z.enum(PARTY) }));
  await hub(c.env).broadcast('site:party', { kind });
  await audit(c.env, c.get('user').id, 'site.party', 'site', null, { kind });
  return c.json({ ok: true });
});

export { r as ownerPowerRoutes };
