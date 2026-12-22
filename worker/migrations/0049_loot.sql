-- Collectibles (src/loot.ts). One row per item. source is unique, so each daily find and invite reward can only be made
-- once. price NULL = not for sale. owner_id NULL = used up in a set (kept a few days so its find cannot be claimed again).
-- mark = id of the last sale or set trade-in, which ties the credit rows to it.
CREATE TABLE IF NOT EXISTS loot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  source TEXT NOT NULL UNIQUE,
  price INTEGER,
  listed_at INTEGER,
  mark TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_loot_owner ON loot(owner_id);
CREATE INDEX IF NOT EXISTS idx_loot_market ON loot(listed_at) WHERE price IS NOT NULL;

-- One-off send effect picked by holding the send button.
ALTER TABLE messages ADD COLUMN fx TEXT;
