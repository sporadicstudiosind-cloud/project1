-- 1.5 admin: new grantable permission keys. Saved role_permissions predate them: grant the defaults. Idempotent.
-- admin: all but impersonate_users and manage_next_access (owner only by default). mod: warn, mute, timeline.
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'issue_warnings')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'issue_warnings');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'mute_users')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'mute_users');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'view_timeline')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'view_timeline');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'view_alts')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'view_alts');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'bulk_actions')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'bulk_actions');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'site_control')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'site_control');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'view_usage')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'view_usage');
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'undo_audit')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'undo_audit');
UPDATE settings
SET value = json_insert(value, '$.mod[#]', 'issue_warnings')
WHERE key = 'role_permissions'
  AND json_type(value, '$.mod') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.mod')) WHERE json_each.value = 'issue_warnings');
UPDATE settings
SET value = json_insert(value, '$.mod[#]', 'mute_users')
WHERE key = 'role_permissions'
  AND json_type(value, '$.mod') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.mod')) WHERE json_each.value = 'mute_users');
UPDATE settings
SET value = json_insert(value, '$.mod[#]', 'view_timeline')
WHERE key = 'role_permissions'
  AND json_type(value, '$.mod') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.mod')) WHERE json_each.value = 'view_timeline');
