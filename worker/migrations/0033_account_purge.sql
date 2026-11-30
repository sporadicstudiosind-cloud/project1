-- ---- account purge ---- Complete account deletion (worker/src/account-purge.ts). Same tables as the Node server
-- (server/src/account-purge.js, server/src/devices.js).
CREATE TABLE IF NOT EXISTS account_purges (
  user_id INTEGER PRIMARY KEY,                 -- no FK: the users row is gone
  source TEXT NOT NULL DEFAULT 'self',         -- 'self' | 'admin' | 'sweep'
  created_at INTEGER NOT NULL,
  step TEXT NOT NULL DEFAULT 'retained',       -- 'retained' -> 'files' -> 'done'
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_account_purges_open ON account_purges(done_at, created_at);
-- Stored objects to delete (only when nothing references them any more). user_id NULL = found by the retroactive sweep.
CREATE TABLE IF NOT EXISTS purge_files (
  key TEXT PRIMARY KEY,
  user_id INTEGER,
  queued_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_purge_files_user ON purge_files(user_id);
-- One-time retroactive sweep state (single row).
CREATE TABLE IF NOT EXISTS account_sweep (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL DEFAULT 'orphans',
  cursor TEXT NOT NULL DEFAULT '',
  started_at INTEGER,
  finished_at INTEGER,
  counts TEXT NOT NULL DEFAULT '{}'
);
-- Sign-up pause kept for the devices of a banned/suspended account after it is deleted (device_links go with it).
-- until NULL = the account was banned. user_id = the deleted account (no FK). device_bans is never touched.
CREATE TABLE IF NOT EXISTS device_signup_holds (
  device_hash TEXT PRIMARY KEY,
  user_id INTEGER,
  until INTEGER,
  created_at INTEGER NOT NULL
);
-- Keeps the message delete cascade's ON DELETE SET NULL on flags an index lookup instead of a scan per message.
CREATE INDEX IF NOT EXISTS idx_flags_message ON moderation_flags(message_id) WHERE message_id IS NOT NULL;
