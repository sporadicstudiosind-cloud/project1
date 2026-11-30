// ---- storage admin ---- File inventory, single-file delete and age/kind purge for Admin → Storage & status.
// Routes live in routes/system.js. Mirrored in worker/src/storage-admin.ts: the "shared shaping" block is identical,
// the backend-specific part reads the upload directory here and the D1 `files` table (or R2/S3 by key) there.
import fs from 'node:fs';
import path from 'node:path';
import { db, now, tx } from './db.js';
import { UPLOAD_DIR } from './app.js';
import { emitToUser } from './socket.js';
import { toMe, broadcastUserUpdated, serializeConversation } from './serialize.js';
import { UPLOAD_KEY_RE, removeUploadFile, clearMessageAttachments, emitMessages } from './media-cleanup.js';
import './deleted-messages.js'; // ---- deleted retention ---- creates deleted_messages: kept deletes count as message references below

// ---------- shared shaping (identical in storage-admin.ts) ----------

export const KINDS = ['photos', 'voice', 'avatars', 'groupPhotos', 'emoji', 'other'];
export const LIST_KINDS = ['all', ...KINDS, 'unused'];
export const PURGE_KINDS = ['photos', 'voice', 'other', 'unused'];
export const LIST_SORTS = ['size', 'date', 'oldest'];
export const PAGE_SIZE = 50;
export const PURGE_BATCH = 25;
const DAY_MS = 86_400_000;

const emptyRefs = () => ({ messages: 0, avatars: 0, groupPhotos: 0, emoji: 0 });
const refTotal = (r) => r.messages + r.avatars + r.groupPhotos + r.emoji;
const typeKind = (type) => (/^image\//.test(type) ? 'photos' : /^audio\//.test(type) ? 'voice' : 'other');
/** Kind of a stored file: what references it (avatar > group photo > emoji), else its content type. */
export const kindOf = (type, refs) => (refs.avatars ? 'avatars' : refs.groupPhotos ? 'groupPhotos' : refs.emoji ? 'emoji' : typeKind(type));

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

/** Map '/uploads/<key>' -> {messages, avatars, groupPhotos, emoji} from REFS_ALL_SQL or REF_ROWS_SQL rows. */
export function refMap(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.url)) m.set(r.url, emptyRefs());
    m.get(r.url)[r.kind] += Number(r.n ?? 1);
  }
  return m;
}

/** entries [{key, type, size, createdAt}] -> the same with refs, kind and used. */
export function inventory(entries, refs) {
  return entries.map((e) => {
    const r = refs.get(`/uploads/${e.key}`) ?? emptyRefs();
    return { ...e, refs: r, kind: kindOf(e.type, r), used: refTotal(r) > 0 };
  });
}

export function summarize(inv) {
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { count: 0, bytes: 0 }]));
  let bytes = 0;
  for (const e of inv) { byKind[e.kind].count++; byKind[e.kind].bytes += e.size; bytes += e.size; }
  return { count: inv.length, bytes, byKind };
}

const bySort = {
  size: (a, b) => b.size - a.size || (a.key < b.key ? -1 : 1),
  date: (a, b) => b.createdAt - a.createdAt || (a.key < b.key ? -1 : 1),
  oldest: (a, b) => a.createdAt - b.createdAt || (a.key < b.key ? -1 : 1),
};
export function pageOf(inv, { kind, sort, page }) {
  const rows = inv.filter((e) => kind === 'all' || (kind === 'unused' ? !e.used : e.kind === kind)).sort(bySort[sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const p = Math.min(page, pages);
  return { total: rows.length, page: p, pages, rows: rows.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE) };
}

/**
 * What an age purge may remove, oldest first: files older than the cutoff that are photos/voice/other (by kind, so
 * avatars, group photos and emoji never are) or, with 'unused', anything nothing references.
 */
export function purgeCandidates(inv, kinds, olderThanDays, at) {
  const cutoff = at - olderThanDays * DAY_MS;
  const unused = kinds.includes('unused');
  return inv.filter((e) => e.createdAt < cutoff && ((unused && !e.used) || (e.kind !== 'avatars' && e.kind !== 'groupPhotos' && e.kind !== 'emoji' && kinds.includes(e.kind))))
    .sort(bySort.oldest);
}

export const fileOut = (e, who) => ({
  key: e.key, url: `/uploads/${e.key}`, type: e.type, bytes: e.size ?? null, createdAt: e.createdAt ?? null, kind: e.kind, refs: e.refs,
  uploaderName: who.get(`/uploads/${e.key}`) ?? null,
});

export const sumRefs = (list) => list.reduce((a, r) => ({
  messages: a.messages + r.messages, avatars: a.avatars + r.avatars, groupPhotos: a.groupPhotos + r.groupPhotos, emoji: a.emoji + r.emoji,
}), emptyRefs());

// ---------- backend-specific (disk) ----------

export const EXT_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', webm: 'audio/webm', mp4: 'video/mp4', mov: 'video/quicktime',
  pdf: 'application/pdf', txt: 'text/plain',
};
const typeOfKey = (key) => EXT_TYPES[path.extname(key).slice(1).toLowerCase()] || 'application/octet-stream';

/** The upload directory: Node keeps no metadata table, so type comes from the extension and the date from mtime. */
export function diskEntries() {
  const entries = [];
  try {
    for (const key of fs.readdirSync(UPLOAD_DIR)) {
      if (key.startsWith('.')) continue; // dot-files are never uploads and can't be removed through the upload path
      try {
        const st = fs.statSync(path.join(UPLOAD_DIR, key));
        if (!st.isFile()) continue;
        entries.push({ key, type: typeOfKey(key), size: st.size, createdAt: Math.round(st.mtimeMs) });
      } catch { /* vanished */ }
    }
  } catch { /* no uploads yet */ }
  return entries;
}

export const fullInventory = () => inventory(diskEntries(), refMap(db.prepare(REFS_ALL_SQL).all()));

export function listFiles({ kind, sort, page }) {
  const p = pageOf(fullInventory(), { kind, sort, page });
  const who = p.rows.length
    ? new Map(db.prepare(WHO_SQL).all(JSON.stringify(p.rows.map((e) => `/uploads/${e.key}`))).map((r) => [r.url, r.name]))
    : new Map();
  return { measured: true, driver: 'disk', total: p.total, page: p.page, pages: p.pages, pageSize: PAGE_SIZE, files: p.rows.map((e) => fileOut(e, who)) };
}

/** Size, type and date of one stored file, or null. */
function statKey(key) {
  try {
    const st = fs.statSync(path.join(UPLOAD_DIR, key));
    return st.isFile() ? { key, type: typeOfKey(key), size: st.size, createdAt: Math.round(st.mtimeMs) } : null;
  } catch { return null; }
}

/**
 * Deletes stored files by key and clears every reference: message attachments (a message with no text left is shown
 * as deleted, like voice auto-delete), user and group avatars (set to NULL) and custom emoji (row deleted). Emits
 * message:updated, user:updated + account:updated and conversation:updated. Keys must already be validated.
 * Returns { removed, bytes, refs, files: [{key, kind, bytes, refs}] } where `removed` counts files that existed or were referenced.
 */
export function deleteFiles(io, keys, { at = now() } = {}) {
  if (!keys.length) return { removed: 0, bytes: 0, refs: emptyRefs(), files: [] };
  const refRows = db.prepare(REF_ROWS_SQL).all(JSON.stringify(keys.map((k) => `/uploads/${k}`)));
  const refs = refMap(refRows);
  const stats = new Map(keys.map((k) => [k, statKey(k)]));
  const files = keys.map((k) => {
    const r = refs.get(`/uploads/${k}`) ?? emptyRefs();
    const st = stats.get(k);
    return { key: k, exists: !!st, kind: kindOf(st?.type ?? typeOfKey(k), r), bytes: st?.size ?? 0, refs: r };
  }).filter((f) => f.exists || refTotal(f.refs) > 0);
  if (!files.length) return { removed: 0, bytes: 0, refs: emptyRefs(), files: [] };
  const live = JSON.stringify(files.map((f) => `/uploads/${f.key}`));
  const idsOf = (kind) => [...new Set(refRows.filter((r) => r.kind === kind).map((r) => r.id))];
  const msgIds = idsOf('messages'), userIds = idsOf('avatars'), convIds = idsOf('groupPhotos');
  let bytes = 0;
  let unlinked = 0;
  for (const f of files) { const b = removeUploadFile(f.key); if (b != null) { bytes += b; unlinked++ } }
  const touched = tx(() => {
    const c = clearMessageAttachments(msgIds, { at });
    if (userIds.length) db.prepare('UPDATE users SET avatar_url = NULL WHERE avatar_url IN (SELECT value FROM json_each(?))').run(live);
    if (convIds.length) db.prepare('UPDATE conversations SET avatar_url = NULL WHERE avatar_url IN (SELECT value FROM json_each(?))').run(live);
    db.prepare('DELETE FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?))').run(live);
    return c.touched;
  });
  emitMessages(io, touched);
  if (io) {
    for (const uid of userIds) {
      broadcastUserUpdated(io, uid);
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
      if (u) emitToUser(io, uid, 'account:updated', toMe(u));
    }
    for (const cid of convIds) {
      for (const { user_id: uid } of db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(cid)) {
        emitToUser(io, uid, 'conversation:updated', serializeConversation(cid, uid));
      }
    }
  }
  return { removed: files.length, unlinked, bytes, refs: sumRefs(files.map((f) => f.refs)), files: files.map(({ exists: _e, ...f }) => f) };
}

/** POST /purge: dry run -> {count, bytes}; real run deletes the oldest PURGE_BATCH -> {removed, bytes, more, refs}. */
export function purgeFiles(io, { kinds, olderThanDays, dryRun }, at = now()) {
  const cand = purgeCandidates(fullInventory(), kinds, olderThanDays, at);
  if (dryRun) return { count: cand.length, bytes: cand.reduce((a, e) => a + e.size, 0) };
  const batch = cand.slice(0, PURGE_BATCH);
  const r = deleteFiles(io, batch.map((e) => e.key), { at });
  return { removed: r.removed, bytes: batch.reduce((a, e) => a + e.size, 0), more: cand.length > PURGE_BATCH && (r.unlinked ?? 0) > 0, refs: r.refs };
}

export const isUploadKey = (key) => typeof key === 'string' && UPLOAD_KEY_RE.test(key);
