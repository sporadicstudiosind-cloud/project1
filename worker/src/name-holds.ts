import type { Env, UserRow } from './env';
import { all, batch, first, now, stmt } from './db';
import { audit, getAllSettings, permissionsFor, type Settings } from './settings';
import { loadBlocklist, matchBlocklist } from './blocklist';
import { findSevere } from './severe-filter';
import { anyProviderConfigured, classifyBatch, loadAi, saveAi } from './ai-providers';
import { toMe, toPublicUser } from './serialize';
import { emitMany, emitToStaff, onlineSet } from './hub';
import { recomputeStrikes, serializeFlag, serializeFlags } from './moderation';
import { crCol } from './custom-roles';
import { HttpError, NAME_HELD_MESSAGE } from './http';

// Port of server/src/name-holds.js (keep the two identical). Name checks, name holds and name locks.
//
// Account names (username + display name) go through the same word filter as messages (built-in severe filter + the
// admin blocklist) and, when AI moderation is on, the AI classifier. Only medium/high severity counts: low-severity
// verdicts are allowed (AI false positives). Never log, audit or echo the matched word.
// - Register and self-service renames that fail are rejected (nothing is lost).
// - The owner's "Scan existing names" puts accounts that fail on a NAME HOLD: hidden from everyone else ("Hidden
//   user"), limited to renaming themselves, with a flag in the moderation queue (model 'name-check', no strike).
//   A passing rename lifts the hold; staff with review_flags can approve the name or force-reset it.
// - A NAME LOCK (staff, lock_names) stops the user changing their own name at all; staff can still rename them.
// Free plan: a scan request checks SCAN_BATCH accounts with ONE AI request and a fixed handful of D1 queries.

export const NAME_REJECTED_MESSAGE = 'Pick a different name: that one is not allowed here.';
export { NAME_HELD_MESSAGE };
export const NAME_LOCKED_MESSAGE = 'Your name has been locked by staff.';
export const NAME_FLAG_MODEL = 'name-check';
export const SCAN_BATCH = 25;

type Sev = 'low' | 'medium' | 'high';
export type NameVerdict = { severity: Sev; reason: string; source: 'filter' | 'ai'; categories?: string[]; model?: string };
type NameItem = { id: number; username: string; displayName: string };
const RANK: Record<Sev, number> = { low: 0, medium: 1, high: 2 };

/** Text the filters see: both names, with the handle also split on underscores so filter words inside it match. */
export const nameText = (username: string, displayName: string) =>
  [displayName ?? '', username ?? '', String(username ?? '').replace(/_+/g, ' ')].filter(Boolean).join('\n');
const aiText = (username: string, displayName: string) =>
  `This is a person's chat profile name, not a message. Display name: ${displayName ?? ''}\nUsername: ${username ?? ''}`;

/** Word filter only. */
function filterName(s: Settings, blocklist: unknown, username: string, displayName: string): NameVerdict | null {
  const text = nameText(username, displayName);
  if ((s as any).severe_filter !== false && findSevere(text)) return { severity: 'high', reason: 'Built-in word filter', source: 'filter' };
  const hits = matchBlocklist(text, blocklist).filter((h) => h.action === 'block' || h.severity !== 'low');
  if (!hits.length) return null;
  const top = hits.reduce((a, b) => (RANK[b.severity] > RANK[a.severity] ? b : a));
  return { severity: top.action === 'block' && top.severity === 'low' ? 'medium' : top.severity, reason: 'Blocklist', source: 'filter' };
}

/** Many accounts at once: the filter first, the rest in ONE AI batch. AI trouble fails open (the name passes). */
export async function checkNames(env: Env, items: NameItem[]) {
  const failures = new Map<number, NameVerdict>();
  if (!items.length) return { failures, aiChecked: true };
  const [s, blocklist] = await Promise.all([getAllSettings(env), loadBlocklist(env)]);
  const rest: NameItem[] = [];
  for (const it of items) {
    const f = filterName(s, blocklist, it.username, it.displayName);
    if (f) failures.set(it.id, f); else rest.push(it);
  }
  let aiChecked = false;
  if (rest.length && s.moderation_enabled && (s as any).name_ai_check !== false && anyProviderConfigured(env, s)) {
    const ai = await loadAi(env);
    try {
      const { verdicts, provider, model } = await classifyBatch(env, ai, rest.map((it) => ({ id: it.id, text: aiText(it.username, it.displayName) })));
      aiChecked = true;
      for (const it of rest) {
        const v = verdicts.get(it.id);
        if (v?.violation && (v.severity === 'medium' || v.severity === 'high')) {
          failures.set(it.id, { severity: v.severity, reason: String(v.reason || 'AI name check').slice(0, 200), source: 'ai', categories: v.categories, model: `${provider}:${model}` });
        }
      }
    } catch (err) {
      console.warn(`[names] AI name check unavailable, names allowed: ${(err as Error)?.message ?? 'unknown error'}`);
    } finally {
      await saveAi(env, ai);
    }
  }
  return { failures, aiChecked };
}

export async function checkName(env: Env, username: string, displayName: string) {
  return (await checkNames(env, [{ id: 1, username, displayName }])).failures.get(1) ?? null;
}

/** Throws 400 "Pick a different name" when the names fail (register / rename). */
export async function assertNameAllowed(env: Env, username: string, displayName: string) {
  if (await checkName(env, username, displayName)) throw new HttpError(400, NAME_REJECTED_MESSAGE, { code: 'name_rejected' });
}

export const isNameFlag = (row: { model?: string | null } | null | undefined) => typeof row?.model === 'string' && row.model.startsWith(NAME_FLAG_MODEL);

/** account:updated to each user + user:updated to everyone sharing a conversation, in one hub call. */
export async function pushUsers(env: Env, userIds: number[]) {
  if (!userIds.length) return;
  const J = JSON.stringify(userIds);
  const [rows, shared, on] = await Promise.all([
    all<UserRow>(env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, J),
    all<{ uid: number; id: number }>(env.DB, `SELECT DISTINCT a.user_id AS uid, b.user_id AS id FROM conversation_members a
      JOIN conversation_members b ON b.conversation_id = a.conversation_id
      WHERE a.user_id IN (SELECT value FROM json_each(?)) AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`, J),
    onlineSet(env),
  ]);
  const items: { userIds: number[]; event: string; data: unknown }[] = [];
  for (const row of rows) {
    const to = [...new Set(shared.filter((x) => x.uid === row.id && x.id !== row.id).map((x) => x.id))];
    items.push({ userIds: to, event: 'user:updated', data: toPublicUser(row, on) });
    items.push({ userIds: [row.id], event: 'user:updated', data: toPublicUser(row, on, { reveal: true }) }); // own real name
    items.push({ userIds: [row.id], event: 'account:updated', data: toMe(row, on, await permissionsFor(env, row)) });
  }
  await emitMany(env, items);
}

/** Holds many accounts (one batch). Already-held accounts are skipped. Returns the held user ids. */
export async function holdNames(env: Env, rows: { id: number; username: string; display_name: string; name_held_at?: number | null }[], verdicts: Map<number, NameVerdict>) {
  const t = now();
  const writes: D1PreparedStatement[] = [];
  const held: number[] = [];
  for (const u of rows) {
    const v = verdicts.get(u.id);
    if (!v || u.name_held_at != null) continue;
    held.push(u.id);
    writes.push(
      stmt(env.DB, 'UPDATE users SET name_held_at = ?, name_held_reason = ? WHERE id = ? AND name_held_at IS NULL', t, v.reason ?? 'Name check', u.id),
      stmt(env.DB, `INSERT INTO moderation_flags
        (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, model, status, created_at)
        VALUES (NULL, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, 'open', ?)`,
        u.id, `${u.display_name} (@${u.username})`, JSON.stringify(['name', ...(v.categories ?? [])]),
        v.severity === 'high' ? 'high' : 'medium', `Name check: ${v.reason ?? ''}`.slice(0, 500),
        v.source === 'ai' ? 'ai' : 'admin', v.model ? `${NAME_FLAG_MODEL}:${v.model}` : NAME_FLAG_MODEL, t),
      stmt(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
        null, 'user.name_hold', 'user', u.id, JSON.stringify({ source: v.source, severity: v.severity }), t),
    );
  }
  if (!writes.length) return held;
  await batch(env.DB, writes);
  await pushUsers(env, held);
  // The new flags to the staff queue (as Node does). Bulk-serialized; at most a few hub calls per request.
  const flags = await all<any>(env.DB, `SELECT * FROM moderation_flags WHERE created_at = ? AND model LIKE '${NAME_FLAG_MODEL}%'
    AND user_id IN (SELECT value FROM json_each(?)) ORDER BY id`, t, JSON.stringify(held));
  for (const f of (await serializeFlags(env, flags)).slice(0, 5)) await emitToStaff(env, 'moderation:flag', f);
  return held;
}

/** One account. Returns the new flag. */
export async function holdName(env: Env, userId: number, verdict: NameVerdict) {
  const u = await first<any>(env.DB, 'SELECT id, username, display_name, name_held_at FROM users WHERE id = ?', userId);
  if (!u) return null;
  const held = await holdNames(env, [u], new Map([[userId, verdict]]));
  if (!held.length) return null;
  const f = await first<{ id: number }>(env.DB, `SELECT id FROM moderation_flags WHERE user_id = ? AND model LIKE '${NAME_FLAG_MODEL}%' ORDER BY id DESC LIMIT 1`, userId);
  return f ? serializeFlag(env, f.id) : null;
}

/** Statements that lift a hold: 'renamed'/'reset' uphold the open name flags, 'approved' dismisses them. */
export function liftStmts(env: Env, userId: number, how: 'renamed' | 'approved' | 'reset', adminId: number | null) {
  const t = now();
  return [
    stmt(env.DB, 'UPDATE users SET name_held_at = NULL, name_held_reason = NULL WHERE id = ?', userId),
    stmt(env.DB, `UPDATE moderation_flags SET status = ?, reviewed_by = ?, reviewed_at = ?
      WHERE user_id = ? AND status = 'open' AND model LIKE '${NAME_FLAG_MODEL}%'`, how === 'approved' ? 'dismissed' : 'upheld', adminId, t, userId),
    stmt(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
      adminId, `user.name_hold_${how}`, 'user', userId, '{}', t),
  ];
}

/** Lifts a name hold and pushes the account/profile updates. */
export async function liftNameHold(env: Env, userId: number, how: 'renamed' | 'approved' | 'reset', adminId: number | null = null, push = true) {
  await batch(env.DB, liftStmts(env, userId, how, adminId));
  await recomputeStrikes(env, userId);
  if (push) await pushUsers(env, [userId]);
}

/** Staff force-reset: neutral handle + display name, hold lifted. */
export async function resetName(env: Env, userId: number, adminId: number) {
  let username = `user${userId}`;
  while (await first(env.DB, 'SELECT 1 AS x FROM users WHERE username = ? COLLATE NOCASE AND id != ?', username, userId)) {
    username = `user${userId}_${[...crypto.getRandomValues(new Uint8Array(2))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  await batch(env.DB, [
    stmt(env.DB, 'UPDATE users SET username = ?, display_name = ? WHERE id = ?', username.slice(0, 24), `User ${userId}`, userId),
    stmt(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
      adminId, 'user.name_reset', 'user', userId, '{}', now()),
    ...liftStmts(env, userId, 'reset', adminId),
  ]);
  await recomputeStrikes(env, userId);
  await pushUsers(env, [userId]);
}

/** Staff name lock on/off. */
export async function setNameLock(env: Env, userId: number, locked: boolean, adminId: number) {
  await stmt(env.DB, 'UPDATE users SET name_locked = ? WHERE id = ?', locked ? 1 : 0, userId).run();
  await audit(env, adminId, locked ? 'user.name_locked' : 'user.name_unlocked', 'user', userId, {});
  await pushUsers(env, [userId]);
}

/**
 * Owner scan: the next SCAN_BATCH accounts after `cursor` (by id), skipping the owner and accounts already held.
 * One AI batch request per call; the client loops with nextCursor until it is null.
 */
export async function scanNames(env: Env, cursor = 0) {
  const rows = await all<{ id: number; username: string; display_name: string; role: string; name_held_at: number | null }>(env.DB,
    'SELECT id, username, display_name, role, name_held_at FROM users WHERE id > ? ORDER BY id LIMIT ?', cursor, SCAN_BATCH);
  const todo = rows.filter((r) => r.role !== 'owner' && r.name_held_at == null);
  const { failures, aiChecked } = await checkNames(env, todo.map((r) => ({ id: r.id, username: r.username, displayName: r.display_name })));
  const held = failures.size ? await holdNames(env, todo, failures) : [];
  const last = rows[rows.length - 1]?.id;
  const remaining = last != null ? ((await first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM users WHERE id > ?', last))?.n ?? 0) : 0;
  return {
    checked: todo.length, held: held.length, aiChecked: todo.length ? aiChecked : true,
    nextCursor: rows.length === SCAN_BATCH && remaining > 0 ? last : null, remaining,
  };
}

/** Staff view of a held account (real name included: staff only). */
export function heldUserView(u: any, on: Set<number> = new Set()) {
  return {
    ...toPublicUser(u, on, { reveal: true })!,
    nameHeldAt: u.name_held_at ?? null, nameHeldReason: u.name_held_reason ?? null, nameLocked: !!u.name_locked,
  };
}
