-- Second site-wide channel "#general" (mirrors server/src/db.js). One global row per global_kind.
ALTER TABLE conversations ADD COLUMN global_kind TEXT;
UPDATE conversations SET global_kind = 'suggestions' WHERE is_global = 1 AND global_kind IS NULL;
DROP INDEX IF EXISTS idx_conv_global;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_global_kind ON conversations(global_kind) WHERE global_kind IS NOT NULL;

-- Idempotent: only created when missing. Slow mode 5s, created_by NULL.
INSERT INTO conversations (type, name, topic, created_by, created_at, updated_at, slow_mode_seconds, is_global, global_kind)
SELECT 'group', 'general', 'Hang out and say hi 👋', NULL,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 5, 1, 'general'
WHERE NOT EXISTS (SELECT 1 FROM conversations WHERE global_kind = 'general');

-- Every existing user joins, notifying on mentions only (no welcome messages are back-filled).
INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
SELECT (SELECT id FROM conversations WHERE global_kind = 'general'), id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'mentions'
FROM users;
