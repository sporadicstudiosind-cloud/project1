-- D1 free tier (5M rows read/day): the AI moderation sweep's pending scan and the pinned-messages lookup were full
-- scans of messages on every run. Partial indexes keep them to the matching rows. Same indexes in server/src/db.js.
CREATE INDEX IF NOT EXISTS idx_messages_pending ON messages(id) WHERE moderation_status = 'pending' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_messages_pinned ON messages(conversation_id, pinned_at) WHERE pinned_at IS NOT NULL AND deleted_at IS NULL;
