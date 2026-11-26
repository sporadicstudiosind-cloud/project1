// Thin async helpers over D1 so ported code reads like the node:sqlite version:
//   await first(db, sql, ...params)  ≈ db.prepare(sql).get(...)
//   await all(db, sql, ...params)    ≈ db.prepare(sql).all(...)
//   await run(db, sql, ...params)    ≈ db.prepare(sql).run(...)  → { changes, lastInsertRowid }
// D1 has no interactive transactions: use `batch(db, [stmt(db, sql, ...), ...])` for atomic multi-statement writes.

type P = unknown;
const norm = (params: P[]) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));

export const stmt = (db: D1Database, sql: string, ...params: P[]) => db.prepare(sql).bind(...norm(params));

export async function first<T = Record<string, any>>(db: D1Database, sql: string, ...params: P[]): Promise<T | null> {
  return (await stmt(db, sql, ...params).first<T>()) ?? null;
}
export async function all<T = Record<string, any>>(db: D1Database, sql: string, ...params: P[]): Promise<T[]> {
  return (await stmt(db, sql, ...params).all<T>()).results ?? [];
}
export async function run(db: D1Database, sql: string, ...params: P[]) {
  const r = await stmt(db, sql, ...params).run();
  return { changes: r.meta.changes ?? 0, lastInsertRowid: Number(r.meta.last_row_id ?? 0) };
}
export async function batch(db: D1Database, statements: D1PreparedStatement[]) {
  return db.batch(statements);
}
/** `IN (?,?,?)` placeholder list for an array (returns '(NULL)' for empty so SQL stays valid). */
export const inList = (n: number) => (n ? `(${Array(n).fill('?').join(',')})` : '(NULL)');
export const now = () => Date.now();
/** Human label of a site-wide conversation for error messages. */
export const globalLabel = (conv: { global_kind?: string | null } | null | undefined) =>
  (conv?.global_kind === 'general' ? '#general' : 'the suggestion box');
