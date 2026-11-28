-- New grantable permission: profile_staff_actions (staff actions from profile cards; admins by default, mods off).
-- Saved role_permissions predate it: give admins the key, as 0018 did for view_system and 0020 for
-- assign_custom_roles. Idempotent.
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'profile_staff_actions')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'profile_staff_actions');
