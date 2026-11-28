-- ---- algo ---- Suggestion box voting. One 👍 (1) / 👎 (-1) per user per message; toggled by POST
-- /api/conversations/:id/messages/:messageId/vote. Counts are aggregated (SUM) at read time and "Top" is ordered by the
-- Wilson score lower bound (src/algo/wilson.ts). Same schema as server/src/db.js (idempotent there).
CREATE TABLE IF NOT EXISTS suggestion_votes (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_suggestion_votes_user ON suggestion_votes(user_id);
