-- Name holds: an account whose username or display name failed the word filter / AI name check is "name-held". It is
-- shown to everyone else as "Hidden user" and can only rename itself until the new name passes or staff approve or
-- reset it. name_held_reason is a short staff-facing reason (never the matched word). Same columns as the Node server
-- (server/src/db.js, "name holds").
ALTER TABLE users ADD COLUMN name_held_at INTEGER;
ALTER TABLE users ADD COLUMN name_held_reason TEXT;
-- name_locked: staff locked the username + display name; the user cannot change either (staff still can).
ALTER TABLE users ADD COLUMN name_locked INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_users_name_held ON users(name_held_at) WHERE name_held_at IS NOT NULL;
