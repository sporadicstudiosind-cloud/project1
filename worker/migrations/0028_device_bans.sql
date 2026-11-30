-- Device ban (escalation, owner-chosen): a device hash listed here (and not expired) cannot register, sign in or use an
-- existing session. Separate from device_links' sign-up pause. user_id = the account the ban was issued through (no FK,
-- so deleting that account does not lift the ban). expires_at NULL = forever. Same table as the Node server
-- (server/src/db.js, "device ban").
CREATE TABLE IF NOT EXISTS device_bans (
  device_hash TEXT PRIMARY KEY,
  user_id INTEGER,
  banned_by INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_device_bans_user ON device_bans(user_id);
