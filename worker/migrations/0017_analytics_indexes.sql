-- Owner analytics (safety review): every chart is a time-bounded GROUP BY, so each needs a range index to avoid full scans.
-- Keep in sync with the "analytics" block in server/src/db.js.
-- idx_messages_created is covering for the daily/hourly/active-user aggregates (created_at, user_id, kind).
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at, user_id, kind);
CREATE INDEX IF NOT EXISTS idx_messages_user_time ON messages(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flags_user_time ON moderation_flags(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flags_conv_time ON moderation_flags(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flags_created ON moderation_flags(created_at);
CREATE INDEX IF NOT EXISTS idx_flags_reporter ON moderation_flags(reporter_id) WHERE reporter_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_target_time ON audit_log(target_type, target_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON message_mentions(user_id);
CREATE INDEX IF NOT EXISTS idx_message_edits_editor ON message_edits(editor_id);
