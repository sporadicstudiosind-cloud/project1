-- Keep D1 row reads low (free plan: 5M rows read/day, enforced).
-- Voice auto-delete sweeps every 10 minutes: only live voice messages are indexed, by age.
CREATE INDEX IF NOT EXISTS idx_messages_voice_age ON messages(created_at) WHERE deleted_at IS NULL AND attachment_type LIKE 'audio/%';
-- Theme stats / badges / leaderboard count a user's reactions and the groups they started.
CREATE INDEX IF NOT EXISTS idx_reactions_user ON reactions(user_id, message_id);
CREATE INDEX IF NOT EXISTS idx_conversations_creator ON conversations(created_by, type);
