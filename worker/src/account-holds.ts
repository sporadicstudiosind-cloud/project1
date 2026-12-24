// Deleting an account hides and locks it for HOLD_DAYS; staff can bring it back until then, and the ChatHub alarm erases
// it afterwards (account-purge.ts). Memberships stay in place, so a restore is complete: only the messages are marked
// deleted (all with the hold's exact time), and groups the person owned are handed over.
import type { Env } from './env';
import { all, batch, first, now, stmt } from './db';
import { eraseAccountStatements } from './account-purge';

export const HOLD_DAYS = 7;
export const HOLD_MS = HOLD_DAYS * 86_400_000;
export interface Hold { user_id: number; source: string; deleted_by: number | null; reason: string; deleted_at: number; purge_at: number; handed_json: string }
interface Handed { c: number; heir: number; was: string }

const chatsOf = async (db: D1Database, uid: number) => (await all<{ id: number }>(db,
  'SELECT c.id FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ? AND c.is_global = 0', uid)).map((x) => x.id);

/** Statements that put an account on hold (one batch), plus the chats to refresh. */
export async function holdAccountStatements(env: Env, uid: number, h: { source: 'self' | 'admin'; by?: number | null; reason?: string }) {
  const db = env.DB; const at = now();
  const [chats, handed] = await Promise.all([
    chatsOf(db, uid),
    // Groups left without an owner go to the longest-standing member who is still around.
    all<Handed>(db, `SELECT m.conversation_id AS c, x.user_id AS heir, x.role AS was FROM conversation_members m
      JOIN conversations cv ON cv.id = m.conversation_id AND cv.type = 'group' AND cv.is_global = 0
      JOIN conversation_members x ON x.conversation_id = m.conversation_id AND x.user_id = (
        SELECT y.user_id FROM conversation_members y JOIN users u ON u.id = y.user_id
        WHERE y.conversation_id = m.conversation_id AND y.user_id != ?1 AND u.deleted_at IS NULL ORDER BY y.joined_at, y.user_id LIMIT 1)
      WHERE m.user_id = ?1 AND m.role = 'owner'
        AND NOT EXISTS (SELECT 1 FROM conversation_members o WHERE o.conversation_id = m.conversation_id AND o.role = 'owner' AND o.user_id != ?1)`, uid),
  ]);
  const J = JSON.stringify(handed);
  return {
    at, purgeAt: at + HOLD_MS, chats,
    statements: [
      stmt(db, `INSERT INTO account_holds (user_id, source, deleted_by, reason, deleted_at, purge_at, handed_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        uid, h.source, h.by ?? null, h.reason ?? '', at, at + HOLD_MS, J),
      stmt(db, 'UPDATE users SET deleted_at = ?, token_version = token_version + 1 WHERE id = ?', at, uid),
      stmt(db, 'UPDATE messages SET deleted_at = ? WHERE user_id = ? AND deleted_at IS NULL', at, uid),
      stmt(db, 'DELETE FROM push_subscriptions WHERE user_id = ?', uid),
      stmt(db, 'DELETE FROM scheduled_messages WHERE user_id = ?', uid),
      ...(handed.length ? [
        stmt(db, `UPDATE conversation_members SET role = 'owner' WHERE EXISTS (SELECT 1 FROM json_each(?) j
          WHERE j.value ->> 'c' = conversation_id AND j.value ->> 'heir' = user_id)`, J),
        stmt(db, `UPDATE conversation_members SET role = 'member' WHERE user_id = ? AND conversation_id IN (SELECT value ->> 'c' FROM json_each(?))`, uid, J),
      ] : []),
      stmt(db, 'DELETE FROM graph_cache'),
    ],
  };
}

export const holdOf = (db: D1Database, uid: number) => first<Hold>(db, 'SELECT * FROM account_holds WHERE user_id = ?', uid);

/** Statements that undo a hold: messages back, groups back (where the stand-in still owns them). */
export async function restoreAccountStatements(env: Env, h: Hold) {
  const db = env.DB; const uid = h.user_id;
  return {
    chats: await chatsOf(db, uid),
    statements: [
      stmt(db, 'UPDATE messages SET deleted_at = NULL WHERE user_id = ? AND deleted_at = ?', uid, h.deleted_at),
      stmt(db, `UPDATE conversation_members SET role = 'owner' WHERE user_id = ?1 AND conversation_id IN (
        SELECT j.value ->> 'c' FROM json_each(?2) j JOIN conversation_members x ON x.conversation_id = j.value ->> 'c' AND x.user_id = j.value ->> 'heir' AND x.role = 'owner')`, uid, h.handed_json),
      stmt(db, `UPDATE conversation_members SET role = (SELECT j.value ->> 'was' FROM json_each(?2) j WHERE j.value ->> 'c' = conversation_id AND j.value ->> 'heir' = user_id)
        WHERE user_id != ?1 AND role = 'owner' AND EXISTS (SELECT 1 FROM json_each(?2) j WHERE j.value ->> 'c' = conversation_id AND j.value ->> 'heir' = user_id)
          AND EXISTS (SELECT 1 FROM conversation_members me WHERE me.conversation_id = conversation_members.conversation_id AND me.user_id = ?1 AND me.role = 'owner')`, uid, h.handed_json),
      stmt(db, 'UPDATE users SET deleted_at = NULL WHERE id = ?', uid),
      stmt(db, 'DELETE FROM account_holds WHERE user_id = ?', uid),
      stmt(db, 'DELETE FROM graph_cache'),
    ],
  };
}

/** Erases one account whose week is over. True when it did something (call again: there may be more). */
export async function eraseDueAccount(env: Env, at = now()): Promise<boolean> {
  const due = await first<{ user_id: number; source: string }>(env.DB, 'SELECT user_id, source FROM account_holds WHERE purge_at <= ? ORDER BY purge_at LIMIT 1', at);
  if (!due) return false;
  const { statements } = await eraseAccountStatements(env, due.user_id, { source: due.source, at });
  await batch(env.DB, statements);
  return true;
}
