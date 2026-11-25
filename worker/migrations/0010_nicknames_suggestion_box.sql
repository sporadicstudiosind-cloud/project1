-- Per-conversation nicknames + the global "Suggestion box" conversation (mirrors server/src/db.js).
ALTER TABLE conversation_members ADD COLUMN nickname TEXT;
ALTER TABLE conversations ADD COLUMN is_global INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_global ON conversations(is_global) WHERE is_global = 1;

-- One global group conversation (created_by NULL), 10s slow mode. Idempotent.
INSERT INTO conversations (type, name, topic, created_by, created_at, updated_at, slow_mode_seconds, is_global)
SELECT 'group', 'Suggestion box', 'Ideas, feedback and feature requests for everyone', NULL,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 10, 1
WHERE NOT EXISTS (SELECT 1 FROM conversations WHERE is_global = 1);

-- Every existing user is a member, notifying on mentions only. New users are added at registration.
INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
SELECT (SELECT id FROM conversations WHERE is_global = 1), id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'mentions'
FROM users;
