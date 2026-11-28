-- Admin → Conversations (list filters/sort and the per-conversation detail view). Same schema in server/src/db.js.
-- Free plan: 5M rows read/day, so the list and detail read counters and small partial indexes instead of scanning
-- every message of a conversation.

-- Messages per conversation (every row: user, system and soft-deleted), kept by triggers so "sort by messages" never
-- counts the messages table.
ALTER TABLE conversations ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0;
UPDATE conversations SET message_count = (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = conversations.id);
CREATE TRIGGER IF NOT EXISTS messages_count_ai AFTER INSERT ON messages BEGIN
  UPDATE conversations SET message_count = message_count + 1 WHERE id = new.conversation_id;
END;
CREATE TRIGGER IF NOT EXISTS messages_count_ad AFTER DELETE ON messages BEGIN
  UPDATE conversations SET message_count = message_count - 1 WHERE id = old.conversation_id;
END;

-- Hidden / deleted / attachment / system messages of one conversation: the list's "has hidden or deleted" filters,
-- the overview tiles, the transcript filter chips and the Media tab read only the matching rows.
CREATE INDEX IF NOT EXISTS idx_messages_conv_hidden ON messages(conversation_id, id) WHERE hidden_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_deleted ON messages(conversation_id, id) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_attach ON messages(conversation_id, id) WHERE attachment_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_system ON messages(conversation_id, id) WHERE kind = 'system';
