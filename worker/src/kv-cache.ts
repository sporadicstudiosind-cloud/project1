// Cross-isolate result cache in D1 (kv_cache): a hit costs one row read. A small in-memory layer skips even that.
const mem = new Map<string, { exp: number; v: unknown }>();

export async function cached<T>(db: D1Database, key: string, ttlMs: number | ((v: T) => number), fn: () => Promise<T>): Promise<T> {
  const t = Date.now();
  const m = mem.get(key);
  if (m && m.exp > t) return m.v as T;
  try {
    const row = await db.prepare('SELECT value, expires_at FROM kv_cache WHERE key = ?').bind(key).first<{ value: string; expires_at: number }>();
    if (row && row.expires_at > t) {
      const v = JSON.parse(row.value) as T;
      mem.set(key, { exp: row.expires_at, v });
      return v;
    }
  } catch { /* table missing: compute */ }
  const v = await fn();
  const exp = t + (typeof ttlMs === 'function' ? ttlMs(v) : ttlMs);
  if (mem.size > 300) mem.clear();
  mem.set(key, { exp, v });
  try {
    await db.prepare('INSERT INTO kv_cache(key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at')
      .bind(key, JSON.stringify(v), exp).run();
  } catch { /* best effort */ }
  return v;
}

/** Drop a key everywhere (this isolate + D1), e.g. after an admin action changes what it summarises. */
export async function uncache(db: D1Database, key: string) {
  mem.delete(key);
  try { await db.prepare('DELETE FROM kv_cache WHERE key = ?').bind(key).run(); } catch { /* ignore */ }
}

/** Per-user message counts (kind 'user'), one scan per 10 minutes for all admin lists. */
export async function messageCounts(db: D1Database): Promise<Map<number, number>> {
  const rows = await cached(db, 'msgcounts', 10 * 60_000, async () =>
    (await db.prepare("SELECT user_id AS u, COUNT(*) AS n FROM messages WHERE kind = 'user' AND user_id IS NOT NULL GROUP BY user_id").all<{ u: number; n: number }>()).results);
  return new Map(rows.map((r) => [r.u, Number(r.n)]));
}
