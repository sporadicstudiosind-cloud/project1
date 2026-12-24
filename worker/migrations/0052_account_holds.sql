-- Deleted accounts wait 7 days, hidden and locked, before they are erased; staff can restore them until then.
ALTER TABLE users ADD COLUMN deleted_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_users_deleted ON users(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS account_holds (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'self',          -- 'self' | 'admin'
  deleted_by INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  deleted_at INTEGER NOT NULL,                  -- also the exact deleted_at of the messages this hid
  purge_at INTEGER NOT NULL,
  handed_json TEXT NOT NULL DEFAULT '[]'        -- groups handed to someone else: [{ c, heir, was }]
);
CREATE INDEX IF NOT EXISTS idx_account_holds_purge ON account_holds(purge_at);
