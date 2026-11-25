-- Staff-granted themes (JSON array of theme ids, NULL = none) and per-chat themes (NULL = each member's own theme).
ALTER TABLE users ADD COLUMN granted_themes TEXT;
ALTER TABLE conversations ADD COLUMN theme TEXT;
