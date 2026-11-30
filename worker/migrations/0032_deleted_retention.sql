-- Deleted-message retention for staff (view_deleted_messages). See worker/src/deleted-messages.ts.
-- A user or staff delete still wipes the messages row; the old content is copied here first (one INSERT per delete)
-- and purged after deleted_retention_days (default 30, owner setting; 0 = keep nothing) by the ChatHub alarm.
-- Deletes made before this migration were already wiped and cannot be recovered.
CREATE TABLE IF NOT EXISTS deleted_messages (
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
CREATE INDEX IF NOT EXISTS idx_deleted_messages_attachment ON deleted_messages(attachment_url) WHERE attachment_url IS NOT NULL;

-- New grantable permission view_deleted_messages (admins and mods by default; the owner always has it).
-- Saved role_permissions predate it: give both roles the key, as 0030 did for spectate_conversations. Idempotent.
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'view_deleted_messages')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'view_deleted_messages');
UPDATE settings
SET value = json_insert(value, '$.mod[#]', 'view_deleted_messages')
WHERE key = 'role_permissions'
  AND json_type(value, '$.mod') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.mod')) WHERE json_each.value = 'view_deleted_messages');
