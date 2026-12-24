// Thin async helpers over D1 so ported code reads like the node:sqlite version:
//   await first(db, sql, ...params)  ≈ db.prepare(sql).get(...)
//   await all(db, sql, ...params)    ≈ db.prepare(sql).all(...)
//   await run(db, sql, ...params)    ≈ db.prepare(sql).run(...)  → { changes, lastInsertRowid }
// D1 has no interactive transactions: use `batch(db, [stmt(db, sql, ...), ...])` for atomic multi-statement writes.

type P = unknown;
const norm = (params: P[]) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));

export const stmt = (db: D1Database, sql: string, ...params: P[]) => db.prepare(sql).bind(...norm(params));

// ---- daily read meter ---- D1's free plan stops the whole app after 5M rows read a day (UTC). Every query adds to a
// count that isolates share through kv_cache (one write per 3k rows), so costly extras can stop early and chat keeps going.
const FLUSH_ROWS = 3_000;
/** Past this many rows in a day, admin statistics only show saved results. */
export const READ_BUDGET = 3_500_000;
export const STATS_PAUSED = "Statistics are paused until 00:00 UTC so chat stays online: today's free database reads are nearly used up.";
const today = () => new Date().toISOString().slice(0, 10);
const meter = { day: '', pending: 0, total: 0 };
export async function countReads(db: D1Database, rows: number | undefined) {
  const day = today();
  if (meter.day !== day) { meter.day = day; meter.pending = 0; meter.total = 0; }
  meter.pending += rows ?? 0;
  if (meter.pending < FLUSH_ROWS) return;
  const n = meter.pending;
  meter.pending = 0;
  try {
    const row = await db.prepare(`INSERT INTO kv_cache(key, value, expires_at) VALUES (?1, ?2, ?3)
      ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + ?2 RETURNING CAST(value AS INTEGER) AS n`)
      .bind(`reads:${day}`, n, Date.now() + 2 * 86_400_000).first<{ n: number }>();
    meter.total = Number(row?.n ?? 0);
  } catch { /* the meter must never break a request */ }
}
/** True once today's reads pass the budget. Slightly low, since an isolate that stops loses what it had not saved yet. */
export async function overReadBudget(db: D1Database): Promise<boolean> {
  const day = today();
  if (meter.day === day && meter.total) return meter.total + meter.pending > READ_BUDGET;
  try {
    const row = await db.prepare('SELECT CAST(value AS INTEGER) AS n FROM kv_cache WHERE key = ?').bind(`reads:${day}`).first<{ n: number }>();
    return Number(row?.n ?? 0) > READ_BUDGET;
  } catch { return false; }
}

export async function first<T = Record<string, any>>(db: D1Database, sql: string, ...params: P[]): Promise<T | null> {
  return (await all<T>(db, sql, ...params))[0] ?? null;
}
export async function all<T = Record<string, any>>(db: D1Database, sql: string, ...params: P[]): Promise<T[]> {
  const r = await stmt(db, sql, ...params).all<T>();
  await countReads(db, r.meta?.rows_read);
  return r.results ?? [];
}
export async function run(db: D1Database, sql: string, ...params: P[]) {
  const r = await stmt(db, sql, ...params).run();
  await countReads(db, r.meta?.rows_read);
  return { changes: r.meta.changes ?? 0, lastInsertRowid: Number(r.meta.last_row_id ?? 0) };
}
export async function batch(db: D1Database, statements: D1PreparedStatement[]) {
  const res = await db.batch(statements);
  await countReads(db, res.reduce((n, r) => n + (r.meta?.rows_read ?? 0), 0));
  return res;
}
/** `IN (?,?,?)` placeholder list for an array (returns '(NULL)' for empty so SQL stays valid). */
export const inList = (n: number) => (n ? `(${Array(n).fill('?').join(',')})` : '(NULL)');
export const now = () => Date.now();
/** Human label of a site-wide conversation for error messages. */
export const globalLabel = (conv: { global_kind?: string | null } | null | undefined) =>
  (conv?.global_kind === 'suggestions' || !conv?.global_kind ? 'the suggestion box' : `#${conv.global_kind}`);
/** The private site channels: 'court' (owner + admins) and 'mods' (owner, admins, mods). Triggers in 0050 keep members = rank. */
export const isStaffChannel = (conv: { global_kind?: string | null } | null | undefined) => conv?.global_kind === 'court' || conv?.global_kind === 'mods';
/** Why nobody can be added to or removed from a site channel by hand. */
export const globalMembersNote = (conv: { global_kind?: string | null }) =>
  (isStaffChannel(conv) ? `${globalLabel(conv)} follows people's site role` : `Everyone is in ${globalLabel(conv)}`);
/** #court is for the owner and admins: staff tools never open it for anyone else. */
export const courtHidden = (conv: { global_kind?: string | null } | null | undefined, role: string | null | undefined) =>
  conv?.global_kind === 'court' && role !== 'owner' && role !== 'admin';
