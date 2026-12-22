-- Member invite links + credits. ref_code is made on first use. credit_ledger is append-only: balance = SUM(amount),
-- and the primary key makes every reward and purchase happen at most once.
ALTER TABLE users ADD COLUMN ref_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ref_code ON users(ref_code) WHERE ref_code IS NOT NULL;
CREATE TABLE IF NOT EXISTS referrals (
  invitee_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  inviter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  eligible INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  rewarded_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_referrals_inviter ON referrals(inviter_id, created_at);
CREATE TABLE IF NOT EXISTS credit_ledger (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  amount INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, ref)
) WITHOUT ROWID;
