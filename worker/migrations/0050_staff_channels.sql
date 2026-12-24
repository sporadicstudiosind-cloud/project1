-- Two private site channels (mirrors server/src/db.js): 'court' (owner + admins) and 'mods' (owner + admins + mods).
-- Triggers keep membership equal to rank, so every path that changes a role adds or removes people in the same write.
INSERT INTO conversations (type, name, topic, created_by, created_at, updated_at, slow_mode_seconds, is_global, global_kind)
SELECT 'group', v.name, v.topic, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 0, 1, v.kind
FROM (SELECT 'court' AS kind, 'court' AS name, 'Owner and admins only: cases, appeals and big decisions' AS topic
  UNION ALL SELECT 'mods', 'mods', 'Owner, admins and mods: day-to-day moderation') v
WHERE NOT EXISTS (SELECT 1 FROM conversations WHERE global_kind = v.kind);

INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
SELECT c.id, u.id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'all'
FROM users u JOIN conversations c ON (c.global_kind = 'court' AND u.role IN ('owner', 'admin')) OR (c.global_kind = 'mods' AND u.role IN ('owner', 'admin', 'mod'))
WHERE u.role IN ('owner', 'admin', 'mod');

CREATE TRIGGER IF NOT EXISTS staff_channels_au AFTER UPDATE OF role ON users WHEN old.role IS NOT new.role BEGIN
  DELETE FROM conversation_members WHERE user_id = new.id AND conversation_id IN (SELECT id FROM conversations
    WHERE (global_kind = 'court' AND new.role NOT IN ('owner', 'admin')) OR (global_kind = 'mods' AND new.role NOT IN ('owner', 'admin', 'mod')));
  INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
    SELECT id, new.id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'all' FROM conversations
    WHERE (global_kind = 'court' AND new.role IN ('owner', 'admin')) OR (global_kind = 'mods' AND new.role IN ('owner', 'admin', 'mod'));
END;
CREATE TRIGGER IF NOT EXISTS staff_channels_ai AFTER INSERT ON users WHEN new.role IN ('owner', 'admin', 'mod') BEGIN
  INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
    SELECT id, new.id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'all' FROM conversations
    WHERE (global_kind = 'court' AND new.role IN ('owner', 'admin')) OR global_kind = 'mods';
END;
