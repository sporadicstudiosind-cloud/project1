-- Cached achievement stats per user ({at, v} JSON), so profiles/themes read one row instead of scanning messages.
ALTER TABLE users ADD COLUMN stats_json TEXT;
