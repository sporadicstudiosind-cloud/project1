-- Admin → Social graph (GET /api/admin/graph, view_user_graph). Worker only: the Node server caches in memory.
-- One row per time window ('7d', '30d', '90d', 'all') holding the computed graph JSON (counts, ids and timestamps only;
-- never message text) for ~10 minutes, so repeat views and other isolates read one row instead of re-running the
-- aggregates against the 5M rows/day budget. computed_at also rate-limits "Refresh" to one recompute per 30s.
CREATE TABLE IF NOT EXISTS graph_cache (
  win TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  computed_at INTEGER NOT NULL
);
