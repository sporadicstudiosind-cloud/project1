// ---- deleted retention ---- Deleted-message retention for staff (permission view_deleted_messages).
// Port of server/src/deleted-messages.js; schema in migrations/0032_deleted_retention.sql.
//
// A user or staff delete still wipes the messages row, so members and every serializer see what they always did.
// retainStatement() is batched just before the wipe and copies the old content into deleted_messages (one row written
// per delete, well inside the D1 free plan's ~100k rows written/day). Staff read it via GET /api/admin/messages/:id/deleted.
//   - Kept for deleted_retention_days (owner setting, default 30; 0 = keep nothing and purge what is kept).
//   - The stored file of a deleted attachment stays while its row is kept (storage-admin counts these rows as message
//     references, so an "unused" purge leaves them alone); purgeExpiredDeleted() removes it afterwards unless something
//     else still uses it. It runs from ChatHub.alarm() at most every PURGE_INTERVAL_MS.
//   - Media clean-up (voice auto-delete, admin storage deletes) is not retained.
//   - purgeDeletedMessagesForUser(env, userId) drops an account's rows (and their files) when the account is deleted.
import type { Env } from './env';
import { all, batch, first, now, stmt } from './db';
import { getAllSettings } from './settings';
import { uploadKeyOf, removeUploadObjects } from './media-cleanup';

export const DAY_MS = 86_400_000;
export const PURGE_BATCH = 50;
export const PURGE_INTERVAL_MS = 6 * 60 * 60_000;
export const VIEW_DELETED_ACTION = 'message.view_deleted';
export const VIEW_THROTTLE_MS = 60 * 60 * 1000;

export const retentionDaysOf = (s: { deleted_retention_days?: unknown }) => {
  const n = Number(s.deleted_retention_days);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30;
};

/**
 * The INSERT that copies a message's current content into deleted_messages; put it in the delete batch BEFORE the
 * wipe. Null when retention is off (nothing to run). Copies nothing when the message is already deleted or empty.
 */
export function retainStatement(env: Env, s: { deleted_retention_days?: unknown }, messageId: number, deletedBy: number | null, at = now()) {
  if (retentionDaysOf(s) <= 0) return null;
  return stmt(env.DB, `INSERT OR REPLACE INTO deleted_messages
      (message_id, conversation_id, user_id, body, attachment_url, attachment_name, attachment_type, deleted_at, deleted_by)
    SELECT id, conversation_id, user_id, COALESCE(body, ''), attachment_url, attachment_name, attachment_type, ?, ?
    FROM messages WHERE id = ? AND deleted_at IS NULL AND (COALESCE(body, '') != '' OR attachment_url IS NOT NULL)`,
  at, deletedBy, messageId);
}

type KeptRow = { message_id: number; attachment_url: string | null };

/** Drops the rows, then removes their stored files that nothing else uses any more. Three queries at most. */
async function dropRows(env: Env, rows: KeptRow[]) {
  if (!rows.length) return { rows: 0, files: 0 };
  await batch(env.DB, [stmt(env.DB, 'DELETE FROM deleted_messages WHERE message_id IN (SELECT value FROM json_each(?))',
    JSON.stringify(rows.map((r) => r.message_id)))]);
  const urls = [...new Set(rows.map((r) => r.attachment_url).filter((u): u is string => !!uploadKeyOf(u)))];
  if (!urls.length) return { rows: rows.length, files: 0 };
  const used = new Set((await all<{ url: string }>(env.DB,
    `SELECT attachment_url AS url FROM messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT attachment_url FROM deleted_messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM conversations WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT url FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?1))`, JSON.stringify(urls))).map((r) => r.url));
  const keys = urls.filter((u) => !used.has(u)).map((u) => uploadKeyOf(u)!);
  await removeUploadObjects(env, keys);
  return { rows: rows.length, files: keys.length };
}

/**
 * Purges kept rows older than deleted_retention_days (all of them when it is 0), at most PURGE_BATCH per call, plus
 * their files. Query budget: settings (cached) + select + delete + refs + file delete <= 5.
 */
export async function purgeExpiredDeleted(env: Env, at = now()): Promise<{ rows: number; files: number; more: boolean }> {
  const days = retentionDaysOf(await getAllSettings(env));
  const cutoff = days > 0 ? at - days * DAY_MS : Number.MAX_SAFE_INTEGER;
  const rows = await all<KeptRow>(env.DB, 'SELECT message_id, attachment_url FROM deleted_messages WHERE deleted_at < ? ORDER BY deleted_at LIMIT ?',
    cutoff, PURGE_BATCH + 1);
  const more = rows.length > PURGE_BATCH;
  return { ...(await dropRows(env, rows.slice(0, PURGE_BATCH))), more };
}

/**
 * Account deletion: drops every kept message the user wrote (and its files) and forgets them as the deleter of
 * anyone else's. Works before or after the users row is deleted. Returns { rows, files }.
 */
export async function purgeDeletedMessagesForUser(env: Env, userId: number): Promise<{ rows: number; files: number }> {
  const rows = await all<KeptRow>(env.DB, 'SELECT message_id, attachment_url FROM deleted_messages WHERE user_id = ?', userId);
  const out = await dropRows(env, rows);
  await batch(env.DB, [stmt(env.DB, 'UPDATE deleted_messages SET deleted_by = NULL WHERE deleted_by = ?', userId)]);
  return out;
}

/** True when the same admin already viewed this message's deleted content within the hour (no new audit row). */
export async function viewedRecently(env: Env, adminId: number, messageId: number) {
  return !!(await first(env.DB, `SELECT 1 AS x FROM audit_log WHERE target_type = 'message' AND target_id = ? AND created_at > ?
    AND admin_id = ? AND action = ? LIMIT 1`, messageId, now() - VIEW_THROTTLE_MS, adminId, VIEW_DELETED_ACTION));
}

const person = (id: number | null, username: string | null, displayName: string | null) =>
  (id == null ? null : { id, username: username ?? null, displayName: displayName ?? null });

/** The API shape of one kept row (joined with author and deleter), or null. Same JSON as server/. */
export async function deletedContentOf(env: Env, messageId: number, days: number) {
  const r = await first<any>(env.DB, `SELECT d.*, a.username AS a_username, a.display_name AS a_display, b.username AS b_username, b.display_name AS b_display
    FROM deleted_messages d LEFT JOIN users a ON a.id = d.user_id LEFT JOIN users b ON b.id = d.deleted_by
    WHERE d.message_id = ?`, messageId);
  if (!r) return null;
  return {
    messageId: r.message_id as number,
    conversationId: r.conversation_id as number,
    author: person(r.user_id, r.a_username, r.a_display),
    body: (r.body ?? '') as string,
    attachment: r.attachment_url ? { url: r.attachment_url as string, name: (r.attachment_name ?? '') as string, type: (r.attachment_type ?? '') as string } : null,
    deletedAt: r.deleted_at as number,
    deletedBy: person(r.deleted_by, r.b_username, r.b_display),
    deletedByAuthor: r.deleted_by != null && r.deleted_by === r.user_id,
    expiresAt: days > 0 ? (r.deleted_at as number) + days * DAY_MS : null,
  };
}
