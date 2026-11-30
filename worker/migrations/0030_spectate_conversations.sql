-- New grantable permission: spectate_conversations (watch any conversation live, read-only; admins by default, mods off).
-- Saved role_permissions predate it: give admins the key, as 0022 did for profile_staff_actions. Idempotent.
-- The owner switch spectating_enabled defaults to on and needs no row (settings.ts SETTING_DEFAULTS).
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'spectate_conversations')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'spectate_conversations');
