-- Message pages skip the three poll lookups when no message on the page is a poll (most pages have none).
ALTER TABLE messages ADD COLUMN has_poll INTEGER NOT NULL DEFAULT 0;
UPDATE messages SET has_poll = 1 WHERE id IN (SELECT message_id FROM polls);
