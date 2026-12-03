-- Verified tick: set by the owner after confirming who someone is. Cleared when the name or handle changes.
ALTER TABLE users ADD COLUMN verified_at INTEGER;
