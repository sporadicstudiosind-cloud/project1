-- Admin → Storage: "which messages use this file" and the unused-file scan read only messages that carry an
-- attachment (index-only), instead of every message (free plan: 5M rows read/day). Same index in server/src/media-cleanup.js.
CREATE INDEX IF NOT EXISTS idx_messages_attachment ON messages(attachment_url) WHERE attachment_url IS NOT NULL;
