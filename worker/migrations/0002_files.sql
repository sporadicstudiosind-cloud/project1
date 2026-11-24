-- Object storage fallback for STORAGE_DRIVER=d1 (dev / tiny deployments). Blobs are capped at 1.5 MB by storage.ts.
CREATE TABLE IF NOT EXISTS files (
  key TEXT PRIMARY KEY,
  content_type TEXT,
  size INTEGER,
  data BLOB,
  created_at INTEGER
);
