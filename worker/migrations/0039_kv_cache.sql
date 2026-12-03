-- Small cross-isolate result cache: one row read instead of re-counting whole tables (admin stats, analytics).
CREATE TABLE IF NOT EXISTS kv_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
-- Backlog expiry only touches old pending rows.
CREATE INDEX IF NOT EXISTS idx_messages_pending_age ON messages(created_at) WHERE moderation_status = 'pending';
