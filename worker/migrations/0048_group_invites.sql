-- Group invite links and weekly group goals. invite_code NULL = no link. group_bans = people removed by an admin, who
-- cannot come back through the link (adding them by hand clears it). group_goals = goals a group has reached.
ALTER TABLE conversations ADD COLUMN invite_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_invite ON conversations(invite_code) WHERE invite_code IS NOT NULL;
CREATE TABLE IF NOT EXISTS group_bans (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS group_goals (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  people INTEGER NOT NULL,
  reached_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, people)
) WITHOUT ROWID;
