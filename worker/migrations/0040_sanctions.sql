-- 1.5 admin: sanctions ledger (warn / mute / ban / limit) and the per-account next-access flag.
-- mute and ban also drive the existing users.suspended_until / users.banned_at columns (enforced by 1.4 code), so the
-- ledger adds history, expiry, strikes and the limit modes without a second enforcement path.
CREATE TABLE IF NOT EXISTS sanctions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('mute','ban','warn','limit')),
  limit_mode TEXT,
  reason TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sanctions_user ON sanctions(user_id, id DESC);
-- The enforcement cache reads only live rows.
CREATE INDEX IF NOT EXISTS idx_sanctions_live ON sanctions(user_id) WHERE revoked_at IS NULL;

ALTER TABLE users ADD COLUMN next_access INTEGER NOT NULL DEFAULT 0;
