-- Announcements feed: staff (broadcast) post, everyone reads, posts can ask for one reply per user.
-- Partial index on the live rows: the newest-id lookup (latest announcement, cached per isolate) and the list's
-- ORDER BY id DESC both read only live rows.
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  ask_reply INTEGER NOT NULL DEFAULT 0,
  reply_prompt TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_announcements_live ON announcements(id) WHERE deleted_at IS NULL;

-- One reply per user per announcement (the primary key enforces it). Edits update body in place.
CREATE TABLE IF NOT EXISTS announcement_replies (
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (announcement_id, user_id)
);

-- Mods get the broadcast permission by default (MOD_DEFAULTS). Saved role_permissions predate it: grant mods the key,
-- as 0030 did for spectate_conversations. Idempotent.
UPDATE settings
SET value = json_insert(value, '$.mod[#]', 'broadcast')
WHERE key = 'role_permissions'
  AND json_type(value, '$.mod') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.mod')) WHERE json_each.value = 'broadcast');
