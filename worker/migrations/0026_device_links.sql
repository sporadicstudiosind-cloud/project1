-- Device bans: which accounts signed in from which device. device_hash is the SHA-256 of the random 128-bit sc_dev
-- cookie id (the raw id is never stored). While any non-exempt linked account is banned or suspended, that device
-- cannot register new accounts (logins are unaffected). last_seen is refreshed at most once a day per row to keep D1
-- writes low. Same table as the Node server (server/src/db.js, "device bans").
CREATE TABLE IF NOT EXISTS device_links (
  device_hash TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  exempt INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_hash, user_id)
);
CREATE INDEX IF NOT EXISTS idx_device_links_user ON device_links(user_id);
