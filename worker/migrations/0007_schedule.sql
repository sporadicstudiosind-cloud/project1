CREATE TABLE scheduled_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  reply_to_id INTEGER,
  send_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_scheduled_due ON scheduled_messages(send_at);
CREATE INDEX idx_scheduled_user ON scheduled_messages(user_id, send_at);
