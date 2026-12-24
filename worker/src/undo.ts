// Undoing staff actions from the audit log: one entry (POST /admin/x/audit/:id/undo) or a person's whole day
// (POST /admin/x/owner/users/:id/undo-day). Every undo checks the caller's own power and rank, refuses when the thing
// has changed since, and writes `audit.undo`.
import type { UserRow } from './env';
import { all, batch, first, now, stmt } from './db';
import { HttpError, need, online, type Ctx } from './http';
import { emitConversationRefresh, emitToUser, hub } from './hub';
import { toMe } from './serialize';
import { permissionsFor } from './settings';
import { assignableRoles, canActOn, ROLES } from './permissions';
import { crCol } from './custom-roles';
import { revokeSanction, type SanctionKind } from './sanctions';

export const KIND_PERM: Record<SanctionKind, string> = { warn: 'issue_warnings', mute: 'mute_users', ban: 'ban_users', limit: 'suspend_users' };
export const REVERSIBLE = new Set([
  'user.role', 'user.verified', 'user.unverified', 'user.ban', 'user.suspend', 'user.edit', 'sanction.add', 'message.hide', 'messages.purge',
  'conversation.rename', 'conversation.slow_mode', 'conversation.read_only',
]);
export interface Touched { user?: number; conv?: number; role?: boolean }

const loadUser = (db: D1Database, id: number) => first<UserRow>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id);
/** Bans and mutes write the account and the audit row in one go, so their times match to within a moment. */
const SAME_WRITE_MS = 5000;

/** Reverses one audit row (not checked here: whether it was undone before). Throws HttpError when it cannot be. */
export async function undoEntry(c: Ctx, row: any): Promise<Touched> {
  if (!REVERSIBLE.has(row.action)) throw new HttpError(400, 'This action cannot be undone');
  const env = c.env; const db = env.DB; const me = c.get('user'); const t = now();
  let d: any = {}; try { d = JSON.parse(row.details) ?? {}; } catch { /* keep {} */ }
  const mark = stmt(db, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    me.id, 'audit.undo', 'audit', row.id, JSON.stringify({ action: row.action, targetType: row.target_type, targetId: row.target_id }), t);
  const reach = (target: UserRow, perm: string) => {
    need(c, perm);
    if (target.id === me.id || !canActOn(me, target, perm, c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this account');
  };

  if (row.action === 'message.hide') {
    need(c, 'hide_messages');
    const m = await first<any>(db, 'SELECT user_id, conversation_id FROM messages WHERE id = ?', row.target_id);
    if (!m) throw new HttpError(400, 'The message no longer exists');
    const author = m.user_id != null ? await loadUser(db, m.user_id) : null;
    if (author && author.id !== me.id) reach(author, 'hide_messages');
    await batch(db, [stmt(db, 'UPDATE messages SET hidden_at = NULL WHERE id = ?', row.target_id), mark]);
    return { conv: m.conversation_id };
  }

  if (String(row.action).startsWith('conversation.')) {
    need(c, 'manage_settings');
    if (row.action === 'conversation.read_only' && me.role !== 'owner') throw new HttpError(403, 'Owner only');
    const [col, before, after] = row.action === 'conversation.rename' ? ['name', d.from, d.to]
      : row.action === 'conversation.slow_mode' ? ['slow_mode_seconds', Number(d.from) || 0, Number(d.to) || 0]
      : ['read_only', d.on ? 0 : 1, d.on ? 1 : 0];
    const conv = await first<any>(db, 'SELECT * FROM conversations WHERE id = ?', row.target_id);
    if (!conv) throw new HttpError(400, 'The chat no longer exists');
    if ((conv[col as string] ?? null) !== (after ?? null)) throw new HttpError(409, 'It has been changed again since');
    await batch(db, [stmt(db, `UPDATE conversations SET ${col} = ? WHERE id = ?`, before ?? null, row.target_id), mark]);
    return { conv: row.target_id };
  }

  const target = row.target_type === 'user' && row.target_id ? await loadUser(db, row.target_id) : null;
  if (!target) throw new HttpError(400, 'The account no longer exists');

  if (row.action === 'messages.purge') {
    // The purge stamped every message it hid with the time of its audit row.
    reach(target, 'hide_messages');
    await batch(db, [stmt(db, 'UPDATE messages SET hidden_at = NULL WHERE user_id = ? AND hidden_at = ?', target.id, row.created_at), mark]);
    return { user: target.id };
  }
  if (row.action === 'user.verified' || row.action === 'user.unverified') {
    if (me.role !== 'owner') throw new HttpError(403, 'Owner only');
    await batch(db, [stmt(db, 'UPDATE users SET verified_at = ? WHERE id = ?', row.action === 'user.verified' ? null : t, target.id), mark]);
    return { user: target.id };
  }
  if (row.action === 'user.role') {
    need(c, 'manage_roles');
    if (target.id === me.id) throw new HttpError(400, 'You cannot change your own role');
    if (!ROLES.includes(d.from)) throw new HttpError(400, 'Nothing to restore');
    if (target.role !== d.to) throw new HttpError(409, 'The role has changed since');
    reach(target, 'manage_roles');
    if (!assignableRoles(me.role).includes(d.from)) throw new HttpError(403, 'You cannot assign that role');
    await batch(db, [stmt(db, 'UPDATE users SET role = ? WHERE id = ?', d.from, target.id), mark]);
    return { user: target.id, role: true };
  }
  if (row.action === 'user.ban') {
    reach(target, 'ban_users');
    if (target.banned_at == null) throw new HttpError(409, 'Already unbanned');
    if (Math.abs(target.banned_at - row.created_at) > SAME_WRITE_MS) throw new HttpError(409, 'They were banned again since');
    await batch(db, [stmt(db, 'UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?', target.id), mark]);
    return { user: target.id };
  }
  if (row.action === 'user.suspend') {
    reach(target, 'suspend_users');
    if (target.suspended_until == null || target.suspended_until !== Number(d.until)) throw new HttpError(409, 'It has already ended or changed');
    await batch(db, [stmt(db, 'UPDATE users SET suspended_until = NULL WHERE id = ?', target.id), mark]);
    return { user: target.id };
  }
  if (row.action === 'user.edit') {
    reach(target, 'edit_users');
    const COL = { displayName: 'display_name', username: 'username', bio: 'bio' } as const;
    const ch = Object.entries(d.changes ?? {}).filter(([k]) => k in COL) as [keyof typeof COL, [string, string]][];
    if (!ch.length) throw new HttpError(400, 'Nothing to restore');
    if (ch.some(([k, [, to]]) => (target as any)[COL[k]] !== to)) throw new HttpError(409, 'It has been changed again since');
    try {
      await batch(db, [stmt(db, `UPDATE users SET ${ch.map(([k]) => `${COL[k]} = ?`).join(', ')} WHERE id = ?`, ...ch.map(([, [from]]) => from), target.id), mark]);
    } catch (e) {
      if (/UNIQUE constraint failed/.test((e as Error).message)) throw new HttpError(409, 'Someone else has taken that username');
      throw e;
    }
    return { user: target.id };
  }
  // sanction.add
  const s = await first<{ kind: SanctionKind }>(db, 'SELECT kind FROM sanctions WHERE id = ?', d.sid);
  if (!s) throw new HttpError(400, 'The sanction no longer exists');
  reach(target, KIND_PERM[s.kind]);
  if (!(await revokeSanction(env, me.id, d.sid, target.id))) throw new HttpError(409, 'Already ended');
  await batch(db, [mark]);
  return { user: target.id };
}

/** Tells the people and chats an undo touched (run after the response). */
export async function refreshTouched(c: Ctx, touched: Touched[]) {
  const env = c.env;
  const roles = new Set(touched.filter((x) => x.role).map((x) => x.user));
  const on = await online(c);
  for (const id of new Set(touched.map((x) => x.user).filter((x): x is number => x != null))) {
    const u = await loadUser(env.DB, id);
    if (!u) continue;
    const p = await permissionsFor(env, u);
    await emitToUser(env, id, 'account:updated', toMe(u, on, p));
    if (roles.has(id)) await hub(env).setStaff({ [id]: p.includes('review_flags') }).catch(() => { /* ignore */ });
  }
  const convs = touched.map((x) => x.conv).filter((x): x is number => x != null);
  if (convs.length) await emitConversationRefresh(env, convs);
}

/** Which of these audit rows were already undone. */
export async function undoneAmong(db: D1Database, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await all<{ target_id: number }>(db, "SELECT target_id FROM audit_log WHERE target_type = 'audit' AND action = 'audit.undo' AND target_id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
  return new Set(rows.map((x) => x.target_id));
}
