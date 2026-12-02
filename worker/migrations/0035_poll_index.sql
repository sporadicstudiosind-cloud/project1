-- D1 read quota: poll options/votes were looked up by message without an index (full scans on every message page).
CREATE INDEX IF NOT EXISTS idx_poll_options_message ON poll_options(message_id, position);
