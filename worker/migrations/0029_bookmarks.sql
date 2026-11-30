-- Bookmarks ("Saved"): private per-user saved messages, listed newest-saved first in the Saved dialog. Rows go with
-- their user or message (ON DELETE CASCADE, like stars). Same table as the Node server (server/src/db.js, "bookmarks").
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_message ON bookmarks(message_id);
