-- Sidebar categories: each user's own headers ("Friends", "School"...) that chats are sorted into.
-- Private per user. A chat sits in at most one of my folders (conversation_members.folder_id, NULL = none).
CREATE TABLE chat_folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_chat_folders_user ON chat_folders(user_id, position);
ALTER TABLE conversation_members ADD COLUMN folder_id INTEGER;
