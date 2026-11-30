// ---- deleted retention ---- Deleted-message retention for staff (permission view_deleted_messages).
// Mirrored in worker/src/deleted-messages.ts (schema: worker/migrations/0032_deleted_retention.sql).
//
// A user or staff delete still wipes the messages row (body '', attachment cleared), so members and every serializer
// see exactly what they always did. Just before the wipe, the old content is copied into deleted_messages (one INSERT
// per delete), where staff with view_deleted_messages can read it through GET /api/admin/messages/:id/deleted.
//   - Kept for deleted_retention_days (owner setting, default 30; 0 = keep nothing and purge what is kept).
//   - The stored file of a deleted attachment is left in place while its row is kept (storage-admin counts these rows
//     as message references, so an "unused" purge leaves them alone); the purge removes the file afterwards unless
//     something else still uses it.
//   - Media clean-up (voice auto-delete, admin storage deletes) is not retained.
//   - purgeDeletedMessagesForUser(userId) drops an account's rows (and their files) when the account is deleted.
import { db, now } from './db.js';
import { getSetting } from './settings.js';
import { uploadKeyOf, removeUploadFile } from './media-cleanup.js';

db.exec(`CREATE TABLE IF NOT EXISTS deleted_messages (
  message_id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  user_id INTEGER,
  body TEXT NOT NULL DEFAULT '',
  attachment_url TEXT,
  attachment_name TEXT,
  attachment_type TEXT,
  deleted_at INTEGER NOT NULL,
  deleted_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_deleted_messages_deleted_at ON deleted_messages(deleted_at);
CREATE INDEX IF NOT EXISTS idx_deleted_messages_user ON deleted_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_deleted_messages_attachment ON deleted_messages(attachment_url) WHERE attachment_url IS NOT NULL;`);

// Same as worker/migrations/0032_deleted_retention.sql: saved role_permissions predate view_deleted_messages, so admins
// and mods get it, as the defaults do. Runs once (marker row), so an owner who later removes it keeps it removed.
const MIGRATION_MARK = 'migration:0032_deleted_retention';
if (!db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').get(MIGRATION_MARK)) {
  for (const role of ['admin', 'mod']) {
    db.exec(`UPDATE settings SET value = json_insert(value, '$.${role}[#]', 'view_deleted_messages')
      WHERE key = 'role_permissions' AND json_type(value, '$.${role}') = 'array'
        AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.${role}')) WHERE json_each.value = 'view_deleted_messages');`);
  }
  db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run(MIGRATION_MARK, 'true');
}

export const DAY_MS = 86_400_000;
export const PURGE_BATCH = 200;
export const VIEW_DELETED_ACTION = 'message.view_deleted';
export const VIEW_THROTTLE_MS = 60 * 60 * 1000;

export const retentionDays = () => {
  const n = Number(getSetting('deleted_retention_days'));
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30;
};

/**
 * Copies a message's current content into deleted_messages. Call inside the delete transaction, BEFORE the wipe.
 * Does nothing when retention is off, the message is already deleted, or there is nothing to keep.
 */
export function retainDeletedMessage(messageId, deletedBy, at = now()) {
  if (retentionDays() <= 0) return;
  db.prepare(`INSERT OR REPLACE INTO deleted_messages
      (message_id, conversation_id, user_id, body, attachment_url, attachment_name, attachment_type, deleted_at, deleted_by)
    SELECT id, conversation_id, user_id, COALESCE(body, ''), attachment_url, attachment_name, attachment_type, ?, ?
    FROM messages WHERE id = ? AND deleted_at IS NULL AND (COALESCE(body, '') != '' OR attachment_url IS NOT NULL)`)
    .run(at, deletedBy ?? null, messageId);
}

/** Of these '/uploads/<key>' URLs, the ones still used by a message, a kept deleted message, an avatar or an emoji. */
function stillUsed(urls) {
  if (!urls.length) return new Set();
  const j = JSON.stringify(urls);
  return new Set(db.prepare(`SELECT attachment_url AS url FROM messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT attachment_url FROM deleted_messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM conversations WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT url FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?1))`).all(j).map((r) => r.url));
}

/** Removes the stored files of rows that were just dropped, unless something else still uses them. Returns the count. */
function removeOrphanFiles(urls) {
  const local = [...new Set(urls.filter((u) => uploadKeyOf(u)))];
  const used = stillUsed(local);
  let removed = 0;
  for (const u of local) if (!used.has(u) && removeUploadFile(uploadKeyOf(u)) != null) removed++;
  return removed;
}

/** Drops the given rows and their no-longer-used files. */
function dropRows(rows) {
  if (!rows.length) return { rows: 0, files: 0 };
  db.prepare('DELETE FROM deleted_messages WHERE message_id IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify(rows.map((r) => r.message_id)));
  return { rows: rows.length, files: removeOrphanFiles(rows.map((r) => r.attachment_url).filter(Boolean)) };
}

/**
 * Purges kept rows older than deleted_retention_days (all of them when it is 0), at most PURGE_BATCH per call, and
 * removes their files. Returns { rows, files, more }.
 */
export function purgeExpiredDeleted(at = now()) {
  const days = retentionDays();
  const cutoff = days > 0 ? at - days * DAY_MS : Number.MAX_SAFE_INTEGER;
  const rows = db.prepare('SELECT message_id, attachment_url FROM deleted_messages WHERE deleted_at < ? ORDER BY deleted_at LIMIT ?')
    .all(cutoff, PURGE_BATCH + 1);
  const more = rows.length > PURGE_BATCH;
  return { ...dropRows(rows.slice(0, PURGE_BATCH)), more };
}

/**
 * Account deletion: drops every kept message the user wrote (and its files) and forgets them as the deleter of
 * anyone else's. Safe inside tx() and before or after the users row is deleted. Returns { rows, files }.
 */
export function purgeDeletedMessagesForUser(dbOrUserId, maybeUserId) {
  // Accepts (userId) or (db, userId), to match the worker's (env, userId). The module's own db handle is always used.
  const userId = typeof dbOrUserId === 'object' && dbOrUserId !== null ? maybeUserId : dbOrUserId;
  const rows = db.prepare('SELECT message_id, attachment_url FROM deleted_messages WHERE user_id = ?').all(userId);
  const out = dropRows(rows);
  db.prepare('UPDATE deleted_messages SET deleted_by = NULL WHERE deleted_by = ?').run(userId);
  return out;
}

/** Writes the message.view_deleted audit row unless the same admin viewed the same message within the hour. */
export function auditViewDeleted(adminId, messageId, details, audit) {
  const seen = db.prepare(`SELECT 1 AS x FROM audit_log WHERE target_type = 'message' AND target_id = ? AND created_at > ?
    AND admin_id = ? AND action = ? LIMIT 1`).get(messageId, now() - VIEW_THROTTLE_MS, adminId, VIEW_DELETED_ACTION);
  if (!seen) audit(adminId, VIEW_DELETED_ACTION, 'message', messageId, details);
}

const person = (id, username, displayName) => (id == null ? null : { id, username: username ?? null, displayName: displayName ?? null });

/** The API shape of one kept row (joined with author and deleter), or null. */
export function deletedContentOf(messageId) {
  const r = db.prepare(`SELECT d.*, a.username AS a_username, a.display_name AS a_display, b.username AS b_username, b.display_name AS b_display
    FROM deleted_messages d LEFT JOIN users a ON a.id = d.user_id LEFT JOIN users b ON b.id = d.deleted_by
    WHERE d.message_id = ?`).get(messageId);
  if (!r) return null;
  return {
    messageId: r.message_id,
    conversationId: r.conversation_id,
    author: person(r.user_id, r.a_username, r.a_display),
    body: r.body ?? '',
    attachment: r.attachment_url ? { url: r.attachment_url, name: r.attachment_name ?? '', type: r.attachment_type ?? '' } : null,
    deletedAt: r.deleted_at,
    deletedBy: person(r.deleted_by, r.b_username, r.b_display),
    deletedByAuthor: r.deleted_by != null && r.deleted_by === r.user_id,
    expiresAt: retentionDays() > 0 ? r.deleted_at + retentionDays() * DAY_MS : null,
  };
}

let timer = null;
/** Hourly purge (Node's equivalent of the worker's ChatHub alarm step). */
export function startDeletedRetentionSweeper() {
  if (timer) return;
  const tick = () => {
    try { for (let i = 0; i < 20 && purgeExpiredDeleted().more; i++); } catch (e) { console.warn('[deleted] purge failed', e?.message); }
  };
  timer = setInterval(tick, 60 * 60e3);
  timer.unref?.();
  setTimeout(tick, 30e3).unref?.();
}
