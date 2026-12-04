// 1.5 sanctions: warn / mute / ban / limit. Mute and ban reuse the 1.4 columns (users.suspended_until, users.banned_at),
// which requireAuth and assertCanPost already enforce, so the ledger only adds history, expiry, strikes and the three
// limit modes. Enforcement is cheap: ONE cached index of live sanctions for the whole site (kv-cache `cached()`, 30 s),
// so the common message costs no D1 read at all (isolate memory hit); a cold isolate pays the usual kv_cache read.
import type { Env } from './env';
import { all, batch, first, now, stmt } from './db';
import { cached, uncache } from './kv-cache';
import { HttpError } from './http';
import { disconnectUser } from './hub';
import { isStaff } from './permissions';

export type SanctionKind = 'mute' | 'ban' | 'warn' | 'limit';
export type LimitMode = 'slow' | 'readonly' | 'nomedia';
export const DAY = 86400e3;
export const WARN_WINDOW_MS = 30 * DAY;
export const SLOW_MODE_MS = 10_000;
const INDEX_KEY = 'sanctions:index';
const INDEX_TTL = 30_000;

type IndexRow = { id: number; u: number; k: SanctionKind; l: LimitMode | null; e: number | null };
type Index = { live: IndexRow[]; expired: IndexRow[] };

/** Every live limit/mute/ban plus timed bans past their end (to lift). Small: only currently sanctioned accounts. */
async function loadIndex(env: Env): Promise<Index> {
  const t = now();
  const rows = await all<IndexRow>(env.DB,
    `SELECT id, user_id AS u, kind AS k, limit_mode AS l, expires_at AS e FROM sanctions
      WHERE revoked_at IS NULL AND kind IN ('limit','ban','mute')`);
  return { live: rows.filter((r) => r.e == null || r.e > t), expired: rows.filter((r) => r.e != null && r.e <= t) };
}
const index = (env: Env) => cached(env.DB, INDEX_KEY, INDEX_TTL, () => loadIndex(env));
export const forgetSanctions = (env: Env) => uncache(env.DB, INDEX_KEY);

/** Limit modes currently in force for a user (empty in the common case). */
export async function activeLimits(env: Env, userId: number): Promise<LimitMode[]> {
  const t = now();
  const ix = await index(env);
  return ix.live.filter((r) => r.u === userId && r.k === 'limit' && (r.e == null || r.e > t) && r.l).map((r) => r.l as LimitMode);
}

const lastSend = new Map<number, number>();
/** Called where messages are created (sendMessage). Staff are never limited. Throws 403/429. */
export async function enforceSanctions(env: Env, user: { id: number; role: string }, opts: { hasAttachment?: boolean } = {}) {
  if (isStaff(user.role)) return;
  const limits = await activeLimits(env, user.id);
  if (!limits.length) return;
  if (limits.includes('readonly')) throw new HttpError(403, 'Your account is in read-only mode right now', { sanction: 'readonly' });
  if (opts.hasAttachment && limits.includes('nomedia')) throw new HttpError(403, 'You cannot send images or files right now', { sanction: 'nomedia' });
  if (limits.includes('slow')) {
    const t = now();
    const wait = SLOW_MODE_MS - (t - (lastSend.get(user.id) ?? 0));
    if (wait > 0) throw new HttpError(429, `Slow mode: wait ${Math.ceil(wait / 1000)}s before sending again`, { sanction: 'slow', retryAfter: Math.ceil(wait / 1000) });
    if (lastSend.size > 500) lastSend.clear();
    lastSend.set(user.id, t);
  }
}

/** Uploads respect the nomedia/readonly limits too. */
export async function enforceUpload(env: Env, user: { id: number; role: string }) {
  if (isStaff(user.role)) return;
  const limits = await activeLimits(env, user.id);
  if (limits.includes('readonly') || limits.includes('nomedia')) throw new HttpError(403, 'You cannot upload files right now', { sanction: 'nomedia' });
}

/**
 * Called from requireAuth only for a banned account: a timed ban whose time is up is lifted on the spot (no cron needed).
 * Returns true when the account was unbanned and the request may continue.
 */
export async function liftExpiredBan(env: Env, user: { id: number }): Promise<boolean> {
  let ix: Index;
  try { ix = await index(env); } catch { return false; }
  const t = now();
  const mine = ix.expired.filter((r) => r.u === user.id && r.k === 'ban');
  if (!mine.length || ix.live.some((r) => r.u === user.id && r.k === 'ban')) return false;
  await batch(env.DB, [
    stmt(env.DB, 'UPDATE sanctions SET revoked_at = ? WHERE user_id = ? AND kind = \'ban\' AND revoked_at IS NULL AND expires_at <= ?', t, user.id, t),
    stmt(env.DB, 'UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?', user.id),
  ]);
  await forgetSanctions(env);
  return true;
}

const present = (r: any) => {
  const t = now();
  return {
    id: r.id, userId: r.user_id, kind: r.kind as SanctionKind, limit: r.limit_mode ?? null, reason: r.reason ?? '',
    createdBy: r.created_by != null ? { id: r.created_by, name: r.creator_name ?? '' } : null,
    createdAt: r.created_at, expiresAt: r.expires_at ?? null, revokedAt: r.revoked_at ?? null,
    active: r.revoked_at == null && (r.expires_at == null || r.expires_at > t),
  };
};

/** History of a user (newest first, 100) and the strike count (active warns). */
export async function sanctionsOf(env: Env, userId: number) {
  const rows = await all<any>(env.DB,
    `SELECT s.*, u.display_name AS creator_name FROM sanctions s LEFT JOIN users u ON u.id = s.created_by
      WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 100`, userId);
  const sanctions = rows.map(present);
  return { sanctions, strikes: sanctions.filter((s) => s.kind === 'warn' && s.active).length };
}

async function strikeCount(env: Env, userId: number) {
  const t = now();
  const r = await first<{ n: number }>(env.DB,
    "SELECT COUNT(*) AS n FROM sanctions WHERE user_id = ? AND kind = 'warn' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND created_at > ?",
    userId, t, t - WARN_WINDOW_MS);
  return Number(r?.n ?? 0);
}

export interface NewSanction { kind: SanctionKind; minutes?: number | null; reason: string; limit?: LimitMode | null }

/** Writes the ledger row plus the 1.4 column change in one batch. Does not check permissions (the route does). */
export type ApplyResult = { sid: number; expiresAt: number | null; escalated: { kind: SanctionKind; sid: number } | null };
export async function applySanction(env: Env, actorId: number | null, targetId: number, s: NewSanction, auto = false): Promise<ApplyResult> {
  const t = now();
  const exp = s.kind === 'warn' ? t + (s.minutes ? s.minutes * 60_000 : WARN_WINDOW_MS) : s.minutes ? t + s.minutes * 60_000 : null;
  if ((s.kind === 'mute') && !exp) throw new HttpError(400, 'A mute needs a length in minutes');
  if (s.kind === 'limit' && !s.limit) throw new HttpError(400, 'A limit needs a mode');
  const db = env.DB;
  const ins = await first<{ id: number }>(db,
    'INSERT INTO sanctions(user_id, kind, limit_mode, reason, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?) RETURNING id',
    targetId, s.kind, s.kind === 'limit' ? s.limit! : null, s.reason, actorId, t, exp);
  const sid = Number(ins!.id);
  const writes: D1PreparedStatement[] = [
    stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
      actorId, 'sanction.add', 'user', targetId,
      JSON.stringify({ sid, kind: s.kind, limit: s.limit ?? null, minutes: s.minutes ?? null, reason: s.reason, ...(auto ? { auto: true } : {}) }), t),
  ];
  if (s.kind === 'mute') writes.push(stmt(db, 'UPDATE users SET suspended_until = ? WHERE id = ?', exp, targetId));
  if (s.kind === 'ban') writes.push(stmt(db, 'UPDATE users SET banned_at = ?, ban_reason = ?, token_version = token_version + 1 WHERE id = ?', t, s.reason, targetId));
  await batch(db, writes);
  await forgetSanctions(env);
  if (s.kind === 'ban') await disconnectUser(env, targetId);

  let escalated: { kind: SanctionKind; sid: number } | null = null;
  if (s.kind === 'warn') {
    const n = await strikeCount(env, targetId);
    // 3 warns inside 30 days -> 1-day mute; 5 -> 7-day ban. Exactly at the threshold, so one warn escalates once.
    if (n === 3) escalated = { kind: 'mute', sid: (await applySanction(env, actorId, targetId, { kind: 'mute', minutes: 1440, reason: 'Automatic: 3 warnings in 30 days' }, true)).sid };
    else if (n === 5) escalated = { kind: 'ban', sid: (await applySanction(env, actorId, targetId, { kind: 'ban', minutes: 7 * 1440, reason: 'Automatic: 5 warnings in 30 days' }, true)).sid };
  }
  return { sid, expiresAt: exp, escalated };
}

/** Ends a sanction early. Returns false when it is unknown or already ended. */
export async function revokeSanction(env: Env, actorId: number | null, sid: number, userId?: number): Promise<{ userId: number; kind: SanctionKind } | null> {
  const row = await first<any>(env.DB, 'SELECT * FROM sanctions WHERE id = ? AND revoked_at IS NULL', sid);
  if (!row || (userId != null && row.user_id !== userId)) return null;
  const t = now();
  const db = env.DB;
  const writes: D1PreparedStatement[] = [
    stmt(db, 'UPDATE sanctions SET revoked_at = ? WHERE id = ?', t, sid),
    stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
      actorId, 'sanction.revoke', 'user', row.user_id, JSON.stringify({ sid, kind: row.kind }), t),
  ];
  if (row.kind === 'mute') writes.push(stmt(db, 'UPDATE users SET suspended_until = NULL WHERE id = ?', row.user_id));
  if (row.kind === 'ban') writes.push(stmt(db, 'UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?', row.user_id));
  await batch(db, writes);
  await forgetSanctions(env);
  return { userId: row.user_id, kind: row.kind };
}
