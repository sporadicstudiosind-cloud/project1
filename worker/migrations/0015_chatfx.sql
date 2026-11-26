-- Fun commands (roll/flip/8ball/shrug), message edit history, and staff-set chat themes.
ALTER TABLE messages ADD COLUMN command TEXT;
ALTER TABLE conversations ADD COLUMN theme_by_staff INTEGER DEFAULT 0;
CREATE TABLE IF NOT EXISTS message_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  edited_at INTEGER NOT NULL,
  editor_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_message_edits_msg ON message_edits(message_id, id);
