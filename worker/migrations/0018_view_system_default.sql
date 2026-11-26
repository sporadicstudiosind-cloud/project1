-- New grantable permissions: view_system (admins by default) and view_analytics (owner-only by default).
-- Saved role_permissions predate them: keep admins' current access to the System view.
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'view_system')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'view_system');
