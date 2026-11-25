CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  previews INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);
