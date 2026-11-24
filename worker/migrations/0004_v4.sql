-- SillyChat v4 (BE-WORKER): owner role. Same change as server/src/db.js v4 block.
-- Exactly one owner: if no owner exists yet, the lowest-id admin becomes the owner. Fresh databases get their owner
-- from the first registration (routes/auth.ts). The role column is free text, so no schema change is needed for roles.
UPDATE users SET role = 'owner'
  WHERE id = (SELECT MIN(id) FROM users WHERE role = 'admin')
    AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner');

-- Destructive-action limit: counts one actor's recent audit rows (ban, suspend, delete, message delete) per hour.
CREATE INDEX IF NOT EXISTS idx_audit_admin_time ON audit_log(admin_id, created_at);
