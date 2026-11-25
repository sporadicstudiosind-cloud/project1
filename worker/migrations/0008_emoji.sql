-- Custom server emoji + quiz polls.
CREATE TABLE IF NOT EXISTS custom_emoji (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shortcode TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
ALTER TABLE polls ADD COLUMN quiz_correct INTEGER;
ALTER TABLE polls ADD COLUMN quiz_explanation TEXT;
