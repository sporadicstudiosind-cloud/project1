// ---- storage admin ---- File inventory, single-file delete and age/kind purge for Admin → Storage & status.
// Port of server/src/storage-admin.js; routes live in routes/system.ts. The "shared shaping" block is identical in both.
// Files are listed from the D1 `files` table (driver 'd1', metadata columns only, never `data`). R2/S3 buckets are never
// listed (that costs operations): there the list is built from what the database references, sizes are unknown, delete
// works by key and purge is unavailable.
// D1 budget per request (free plan ~50 queries): list <= 4, delete <= ~25 (user/profile emits capped), purge batch <= ~15.
import type { Env } from './env';
import { all, batch, stmt, now } from './db';
import { HttpError } from './http';
import { storageDriver } from './storage';
import { emitMessages } from './moderation';
import { emitConversationRefresh, emitToUser, emitToUsers, onlineSet } from './hub';
import { toMe, toPublicUser } from './serialize';
import { permissionsFor } from './settings';
import { crCol } from './custom-roles';
import { UPLOAD_KEY_RE, removeUploadObjects, clearAttachmentStatements } from './media-cleanup';

// ---------- shared shaping (identical in storage-admin.js) ----------

export const KINDS = ['photos', 'voice', 'avatars', 'groupPhotos', 'emoji', 'other'] as const;
export type Kind = (typeof KINDS)[number];
export const LIST_KINDS = ['all', ...KINDS, 'unused'] as const;
export const PURGE_KINDS = ['photos', 'voice', 'other', 'unused'] as const;
export const LIST_SORTS = ['size', 'date', 'oldest'] as const;
export type ListKind = (typeof LIST_KINDS)[number];
export type PurgeKind = (typeof PURGE_KINDS)[number];
export type ListSort = (typeof LIST_SORTS)[number];
export const PAGE_SIZE = 50;
export const PURGE_BATCH = 10; // keeps one request well under the free plan's ~50 subrequests
const DAY_MS = 86_400_000;

export type Refs = { messages: number; avatars: number; groupPhotos: number; emoji: number };
export type Entry = { key: string; type: string; size: number; createdAt: number };
export type Item = Entry & { refs: Refs; kind: Kind; used: boolean };

const emptyRefs = (): Refs => ({ messages: 0, avatars: 0, groupPhotos: 0, emoji: 0 });
const refTotal = (r: Refs) => r.messages + r.avatars + r.groupPhotos + r.emoji;
const typeKind = (type: string): Kind => (/^image\//.test(type) ? 'photos' : /^audio\//.test(type) ? 'voice' : 'other');
/** Kind of a stored file: what references it (avatar > group photo > emoji), else its content type. */
export const kindOf = (type: string, refs: Refs): Kind => (refs.avatars ? 'avatars' : refs.groupPhotos ? 'groupPhotos' : refs.emoji ? 'emoji' : typeKind(type));

/** Every reference to a local upload, counted per URL and kind. The message part is an index-only scan (migration 0021). */
export const REFS_ALL_SQL = `SELECT url, kind, COUNT(*) AS n FROM (
    SELECT avatar_url AS url, 'avatars' AS kind FROM users WHERE avatar_url LIKE '/uploads/%'
    UNION ALL SELECT avatar_url, 'groupPhotos' FROM conversations WHERE avatar_url LIKE '/uploads/%'
    UNION ALL SELECT url, 'emoji' FROM custom_emoji WHERE url LIKE '/uploads/%'
    UNION ALL SELECT attachment_url, 'messages' FROM messages WHERE attachment_url IS NOT NULL AND attachment_url LIKE '/uploads/%'
    UNION ALL SELECT attachment_url, 'messages' FROM deleted_messages WHERE attachment_url IS NOT NULL AND attachment_url LIKE '/uploads/%'
  ) GROUP BY url, kind`;
/** Each referencing row (kind, id, url) for a json_each(?1) list of URLs: what a delete has to clear. */
export const REF_ROWS_SQL = `SELECT 'messages' AS kind, id, attachment_url AS url FROM messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT 'avatars', id, avatar_url FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT 'groupPhotos', id, avatar_url FROM conversations WHERE avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT 'emoji', id, url FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?1))`;
/** Who uploaded each of a page of files (the first referencing message's author, user, group creator or emoji author). */
export const WHO_SQL = `SELECT url, name FROM (
  SELECT m.attachment_url AS url, u.display_name AS name FROM messages m JOIN users u ON u.id = m.user_id WHERE m.attachment_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT avatar_url, display_name FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT c.avatar_url, u.display_name FROM conversations c JOIN users u ON u.id = c.created_by WHERE c.avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT e.url, u.display_name FROM custom_emoji e JOIN users u ON u.id = e.created_by WHERE e.url IN (SELECT value FROM json_each(?1)))`;

type RefRow = { url: string; kind: keyof Refs; n?: number; id?: number };
/** Map '/uploads/<key>' -> {messages, avatars, groupPhotos, emoji} from REFS_ALL_SQL or REF_ROWS_SQL rows. */
export function refMap(rows: RefRow[]) {
  const m = new Map<string, Refs>();
  for (const r of rows) {
    if (!m.has(r.url)) m.set(r.url, emptyRefs());
    m.get(r.url)![r.kind] += Number(r.n ?? 1);
  }
  return m;
}

/** entries [{key, type, size, createdAt}] -> the same with refs, kind and used. */
export function inventory(entries: Entry[], refs: Map<string, Refs>): Item[] {
  return entries.map((e) => {
    const r = refs.get(`/uploads/${e.key}`) ?? emptyRefs();
    return { ...e, refs: r, kind: kindOf(e.type, r), used: refTotal(r) > 0 };
  });
}

export function summarize(inv: Item[]) {
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { count: 0, bytes: 0 }])) as Record<Kind, { count: number; bytes: number }>;
  let bytes = 0;
  for (const e of inv) { byKind[e.kind].count++; byKind[e.kind].bytes += e.size; bytes += e.size; }
  return { count: inv.length, bytes, byKind };
}

const bySort: Record<ListSort, (a: Item, b: Item) => number> = {
  size: (a, b) => b.size - a.size || (a.key < b.key ? -1 : 1),
  date: (a, b) => b.createdAt - a.createdAt || (a.key < b.key ? -1 : 1),
  oldest: (a, b) => a.createdAt - b.createdAt || (a.key < b.key ? -1 : 1),
};
export function pageOf(inv: Item[], { kind, sort, page }: { kind: ListKind; sort: ListSort; page: number }) {
  const rows = inv.filter((e) => kind === 'all' || (kind === 'unused' ? !e.used : e.kind === kind)).sort(bySort[sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const p = Math.min(page, pages);
  return { total: rows.length, page: p, pages, rows: rows.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE) };
}

/**
 * What an age purge may remove, oldest first: files older than the cutoff that are photos/voice/other (by kind, so
 * avatars, group photos and emoji never are) or, with 'unused', anything nothing references.
 */
export function purgeCandidates(inv: Item[], kinds: PurgeKind[], olderThanDays: number, at: number) {
  const cutoff = at - olderThanDays * DAY_MS;
  const unused = kinds.includes('unused');
  return inv.filter((e) => e.createdAt < cutoff && ((unused && !e.used) || (e.kind !== 'avatars' && e.kind !== 'groupPhotos' && e.kind !== 'emoji' && (kinds as string[]).includes(e.kind))))
    .sort(bySort.oldest);
}

export const fileOut = (e: Item, who: Map<string, string>, measured = true) => ({
  key: e.key, url: `/uploads/${e.key}`, type: e.type, bytes: measured ? e.size : null, createdAt: e.createdAt || null, kind: e.kind, refs: e.refs,
  uploaderName: who.get(`/uploads/${e.key}`) ?? null,
});

export const sumRefs = (list: Refs[]) => list.reduce((a, r) => ({
  messages: a.messages + r.messages, avatars: a.avatars + r.avatars, groupPhotos: a.groupPhotos + r.groupPhotos, emoji: a.emoji + r.emoji,
}), emptyRefs());

// ---------- backend-specific (D1 files table, or R2/S3 by key) ----------

const keyOfUrl = (url: string) => url.slice('/uploads/'.length);
export const isUploadKey = (key: unknown): key is string => typeof key === 'string' && UPLOAD_KEY_RE.test(key);
/** True when files can be listed (and so purged): the D1 driver with its `files` table. */
export const filesListed = (env: Env) => storageDriver(env) === 'd1';

async function d1Entries(env: Env): Promise<Entry[]> {
  const rows = await all<{ key: string; content_type: string | null; size: number | null; created_at: number | null }>(env.DB,
    'SELECT key, content_type, size, created_at FROM files');
  return rows.map((f) => ({ key: String(f.key), type: f.content_type || 'application/octet-stream', size: Number(f.size ?? 0), createdAt: Number(f.created_at ?? 0) }));
}

/** Two queries: file metadata + every reference. Only for the D1 driver. */
export async function fullInventory(env: Env): Promise<Item[]> {
  const [entries, refRows] = await Promise.all([d1Entries(env), all<RefRow>(env.DB, REFS_ALL_SQL)]);
  return inventory(entries, refMap(refRows));
}

/**
 * R2/S3: the bucket is not listed, so the list holds what the database references (sizes unknown). The date is the
 * first message that carried the file, or when the user / group / emoji row was created.
 */
async function referencedEntries(env: Env): Promise<Item[]> {
  const rows = await all<{ url: string; kind: keyof Refs; type: string | null; created_at: number | null; n: number }>(env.DB,
    `SELECT attachment_url AS url, 'messages' AS kind, MIN(attachment_type) AS type, MIN(created_at) AS created_at, COUNT(*) AS n
       FROM messages WHERE attachment_url IS NOT NULL AND attachment_url LIKE '/uploads/%' GROUP BY attachment_url
     UNION ALL SELECT avatar_url, 'avatars', NULL, created_at, 1 FROM users WHERE avatar_url LIKE '/uploads/%'
     UNION ALL SELECT avatar_url, 'groupPhotos', NULL, created_at, 1 FROM conversations WHERE avatar_url LIKE '/uploads/%'
     UNION ALL SELECT url, 'emoji', NULL, created_at, 1 FROM custom_emoji WHERE url LIKE '/uploads/%'`);
  const refs = refMap(rows);
  const meta = new Map<string, Entry>();
  for (const r of rows) {
    const key = keyOfUrl(r.url);
    if (!isUploadKey(key)) continue;
    const e = meta.get(key) ?? { key, type: '', size: 0, createdAt: 0 };
    if (r.type && !e.type) e.type = r.type;
    const t = Number(r.created_at ?? 0);
    if (t && (!e.createdAt || t < e.createdAt)) e.createdAt = t;
    meta.set(key, e);
  }
  for (const e of meta.values()) if (!e.type) e.type = r2TypeGuess(e.key);
  return inventory([...meta.values()], refs);
}
const r2TypeGuess = (key: string) => (/\.(png|jpe?g|gif|webp|avif|bmp)$/.test(key) ? 'image/*' : /\.(mp3|wav|ogg|m4a|webm)$/.test(key) ? 'audio/*' : 'application/octet-stream');

export async function listFiles(env: Env, q: { kind: ListKind; sort: ListSort; page: number }) {
  const driver = storageDriver(env);
  const measured = filesListed(env);
  const inv = measured ? await fullInventory(env) : await referencedEntries(env);
  // Unlisted buckets: no sizes (size sort falls back to newest first) and nothing is known to be unused.
  const p = pageOf(inv, { ...q, sort: !measured && q.sort === 'size' ? 'date' : q.sort });
  const who = p.rows.length
    ? new Map((await all<{ url: string; name: string }>(env.DB, WHO_SQL, JSON.stringify(p.rows.map((e) => `/uploads/${e.key}`)))).map((x) => [x.url, x.name]))
    : new Map<string, string>();
  return { measured, driver, total: p.total, page: p.page, pages: p.pages, pageSize: PAGE_SIZE, files: p.rows.map((e) => fileOut(e, who, measured)) };
}

/** Size and type of stored objects by key: D1 reads the metadata columns; R2 asks HEAD; S3 is not asked (unknown). */
async function objectMeta(env: Env, keys: string[]): Promise<Map<string, { type: string; size: number } | 'unknown'>> {
  const out = new Map<string, { type: string; size: number } | 'unknown'>();
  const driver = storageDriver(env);
  if (driver === 'd1') {
    const rows = await all<{ key: string; content_type: string | null; size: number | null }>(env.DB,
      'SELECT key, content_type, size FROM files WHERE key IN (SELECT value FROM json_each(?))', JSON.stringify(keys));
    for (const r of rows) out.set(r.key, { type: r.content_type || 'application/octet-stream', size: Number(r.size ?? 0) });
  } else if (driver === 'r2' && env.UPLOADS) {
    const heads = await Promise.all(keys.map((k) => env.UPLOADS!.head(k).catch(() => null)));
    keys.forEach((k, i) => { const h = heads[i]; if (h) out.set(k, { type: h.httpMetadata?.contentType || 'application/octet-stream', size: h.size }); });
  } else {
    for (const k of keys) out.set(k, 'unknown');
  }
  return out;
}

const MAX_MESSAGE_EMITS = 10; // one hub call each
const MAX_PROFILE_EMITS = 3; // ~4 queries each

/**
 * Deletes stored objects by key and clears every reference: message attachments (a message with no text left is
 * shown as deleted, like voice auto-delete), user and group avatars (NULL) and custom emoji (row deleted). Emits
 * message:updated, user:updated + account:updated and conversation:updated. Keys must already be validated.
 * Returns { removed, bytes, refs, files: [{key, kind, bytes, refs}] }; `removed` counts files that existed or were referenced.
 */
export async function deleteFiles(env: Env, keys: string[], { at = now(), origin }: { at?: number; origin?: string } = {}) {
  const none = { removed: 0, bytes: 0, refs: emptyRefs(), files: [] as { key: string; kind: Kind; bytes: number; refs: Refs }[] };
  if (!keys.length) return none;
  const [refRows, meta] = await Promise.all([
    all<RefRow & { id: number }>(env.DB, REF_ROWS_SQL, JSON.stringify(keys.map((k) => `/uploads/${k}`))),
    objectMeta(env, keys),
  ]);
  const refs = refMap(refRows);
  const files = keys.map((k) => {
    const r = refs.get(`/uploads/${k}`) ?? emptyRefs();
    const m = meta.get(k);
    const known = m && m !== 'unknown' ? m : null;
    return { key: k, exists: !!m, kind: kindOf(known?.type ?? r2TypeGuess(k), r), bytes: known?.size ?? 0, refs: r };
  }).filter((f) => f.exists || refTotal(f.refs) > 0);
  if (!files.length) return none;
  const idsOf = (kind: keyof Refs) => [...new Set(refRows.filter((r) => r.kind === kind).map((r) => r.id))];
  const msgIds = idsOf('messages'), userIds = idsOf('avatars'), convIds = idsOf('groupPhotos');
  const live = JSON.stringify(files.map((f) => `/uploads/${f.key}`));

  const { statements } = await clearAttachmentStatements(env, msgIds, { at });
  if (userIds.length) statements.push(stmt(env.DB, 'UPDATE users SET avatar_url = NULL WHERE avatar_url IN (SELECT value FROM json_each(?))', live));
  if (convIds.length) statements.push(stmt(env.DB, 'UPDATE conversations SET avatar_url = NULL WHERE avatar_url IN (SELECT value FROM json_each(?))', live));
  if (idsOf('emoji').length) statements.push(stmt(env.DB, 'DELETE FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?))', live));
  if (statements.length) await batch(env.DB, statements);
  // Objects go only after nothing points at them, so a failure can't leave messages linking to a missing file.
  await removeUploadObjects(env, files.map((f) => f.key), origin);

  try {
    if (msgIds.length) await emitMessages(env, msgIds.slice(0, MAX_MESSAGE_EMITS));
    if (userIds.length) await emitProfiles(env, userIds.slice(0, MAX_PROFILE_EMITS));
    if (convIds.length) await emitConversationRefresh(env, convIds);
  } catch (err) { console.warn('[storage] emit failed', (err as Error)?.message); }
  return {
    removed: files.length, bytes: files.reduce((a, f) => a + f.bytes, 0), refs: sumRefs(files.map((f) => f.refs)),
    files: files.map(({ exists: _e, ...f }) => f),
  };
}

/** user:updated to everyone who shares a conversation with the user, account:updated to the user (as users.ts does). */
async function emitProfiles(env: Env, userIds: number[]) {
  const on = await onlineSet(env);
  for (const uid of userIds) {
    const [row] = await all<any>(env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, uid);
    if (!row) continue;
    const shared = await all<{ id: number }>(env.DB, `SELECT DISTINCT b.user_id AS id FROM conversation_members a
      JOIN conversation_members b ON b.conversation_id = a.conversation_id
      WHERE a.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`, uid);
    await emitToUsers(env, [...new Set([uid, ...shared.map((s) => s.id)])], 'user:updated', toPublicUser(row, on));
    await emitToUser(env, uid, 'account:updated', toMe(row, on, await permissionsFor(env, row)));
  }
}

/** POST /purge: dry run -> {count, bytes}; real run deletes the oldest PURGE_BATCH -> {removed, bytes, more, refs}. */
export async function purgeFiles(env: Env, { kinds, olderThanDays, dryRun }: { kinds: PurgeKind[]; olderThanDays: number; dryRun: boolean },
  { at = now(), origin }: { at?: number; origin?: string } = {}) {
  if (!filesListed(env)) throw new HttpError(409, 'Clean-up needs a file listing, which this storage (an R2/S3 bucket) does not provide. Delete files one by one instead.');
  const cand = purgeCandidates(await fullInventory(env), kinds, olderThanDays, at);
  if (dryRun) return { count: cand.length, bytes: cand.reduce((a, e) => a + e.size, 0) };
  const chunk = cand.slice(0, PURGE_BATCH);
  const r = await deleteFiles(env, chunk.map((e) => e.key), { at, origin });
  return { removed: r.removed, bytes: chunk.reduce((a, e) => a + e.size, 0), more: cand.length > PURGE_BATCH && r.removed > 0, refs: r.refs };
}
