-- Custom roles (mirrors server/src/db.js "custom roles"): owner-defined roles with a symbol, name and colour, extra
-- grantable permissions (JSON array), perks (JSON object of booleans) and public profile stats (JSON array).
-- position: higher = shown first and ranks higher. Caps (25 roles, 10 per person) are enforced by the API.
CREATE TABLE IF NOT EXISTS custom_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#6366f1',
  position INTEGER NOT NULL DEFAULT 0,
  permissions TEXT NOT NULL DEFAULT '[]',
  perks TEXT NOT NULL DEFAULT '{}',
  stats TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

-- Who holds which role. D1 enforces foreign keys, so deleting a role or a user cascades; the API also deletes the
-- rows explicitly in the same batch.
CREATE TABLE IF NOT EXISTS user_custom_roles (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES custom_roles(id) ON DELETE CASCADE,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_user_custom_roles_role ON user_custom_roles(role_id);

-- New grantable permissions: assign_custom_roles (admins by default) and manage_custom_roles (owner-only by default).
-- Saved role_permissions predate them: give admins assign_custom_roles, as 0018 did for view_system. Idempotent.
UPDATE settings
SET value = json_insert(value, '$.admin[#]', 'assign_custom_roles')
WHERE key = 'role_permissions'
  AND json_type(value, '$.admin') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'assign_custom_roles');
