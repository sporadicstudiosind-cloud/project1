-- Account-synced appearance prefs (JSON), profile banner color (#rrggbb), and staff leaderboard hiding.
ALTER TABLE users ADD COLUMN prefs TEXT;
ALTER TABLE users ADD COLUMN banner_color TEXT;
ALTER TABLE users ADD COLUMN leaderboard_hidden INTEGER NOT NULL DEFAULT 0;
