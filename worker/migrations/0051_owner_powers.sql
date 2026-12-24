-- Owner powers: pause a staff member, lend a power for a while, lock a chat, and hold big staff actions for the owner's OK.
ALTER TABLE users ADD COLUMN powers_frozen_at INTEGER;
ALTER TABLE users ADD COLUMN lent_json TEXT;
ALTER TABLE conversations ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS staff_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting',
  result TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_staff_requests ON staff_requests(status, id);
