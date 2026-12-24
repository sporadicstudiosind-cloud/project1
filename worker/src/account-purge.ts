// ---- account purge ---- Complete account deletion + one-time retroactive sweep. Port of server/src/account-purge.js
// (read its header for the full design); schema in migrations/0033_account_purge.sql.
// Free-plan budget: eraseAccount is 2 reads + one atomic batch (~15 statements), whatever the account posted; the
// foreign keys inside D1 do the row deletes (one statement). purgeStep / sweepStep each use <= ~6 queries and one
// storage call (R2: one delete of up to 1000 keys; S3: at most S3_PER_TICK single deletes; D1: one DELETE), and run
// from the ChatHub alarm (hub.ts) until nothing is left. Every step is idempotent and resumable.
import type { Env } from './env';
import { all, first, run, batch, stmt, now } from './db';
import { storageDriver, deleteObject } from './storage';
import { purgeDeletedMessagesForUser } from './deleted-messages';

export const R2_BATCH = 1000;   // R2 delete() takes up to 1000 keys per call
export const D1_BATCH = 200;
export const S3_PER_TICK = 20;  // one subrequest each
export const SWEEP_BATCH = 200;
export const SWEEP_USERS = 3;   // orphan accounts erased per sweep step (one batch each)
export const SWEEP_FILE_MIN_AGE_MS = 7 * 86_400_000;
export const SWEEP_PHASES = ['orphans', 'placeholders', 'conversations', 'files', 'done'] as const;
const PLACEHOLDER_MAX = 5000;
const LOOSE_KEY_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const j = (v: unknown) => JSON.stringify(v);

const USER_TABLES: [string, string][] = [
  ['reactions', 'user_id'], ['poll_votes', 'user_id'], ['stars', 'user_id'], ['bookmarks', 'user_id'],
  ['message_mentions', 'user_id'], ['suggestion_votes', 'user_id'], ['push_subscriptions', 'user_id'],
  ['scheduled_messages', 'user_id'], ['user_custom_roles', 'user_id'], ['user_notes', 'user_id'],
  ['moderation_flags', 'user_id'], ['blocks', 'blocker_id'], ['blocks', 'blocked_id'], ['device_links', 'user_id'],
  ['conversation_members', 'user_id'], ['group_bans', 'user_id'], ['referrals', 'invitee_id'], ['referrals', 'inviter_id'], ['credit_ledger', 'user_id'],
];
const SET_NULL: [string, string][] = [
  ['moderation_flags', 'reporter_id'], ['moderation_flags', 'reviewed_by'], ['message_edits', 'editor_id'],
  ['custom_emoji', 'created_by'], ['conversations', 'created_by'], ['invites', 'created_by'],
  ['user_custom_roles', 'assigned_by'], ['user_notes', 'admin_id'], ['audit_log', 'admin_id'],
];
const MESSAGE_SIDE = ['reactions', 'stars', 'bookmarks', 'message_mentions', 'polls', 'message_edits', 'suggestion_votes'];

/**
 * Stage 1: statements that erase an account (or the content of an id with no users row), to run as ONE batch, plus
 * the conversations that survive (refresh their members). Two read queries. `extra` statements (e.g. the audit row)
 * go in the same batch.
 */
export async function eraseAccountStatements(env: Env, uid: number, { source = 'self', at = now() } = {}) {
  const db = env.DB;
  const conv = await all<{ id: number; doomed: number }>(db, `SELECT c.id,
      (NOT EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = c.id AND y.user_id != ?1)
        OR (c.type = 'dm' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND (m.user_id IS NULL OR m.user_id != ?1)))) AS doomed
    FROM conversations c WHERE c.is_global = 0 AND c.id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?1)`, uid);
  const doomed = conv.filter((c) => c.doomed).map((c) => c.id);
  const survivors = conv.filter((c) => !c.doomed).map((c) => c.id);
  const [ph, live] = await Promise.all([
    all<{ id: number }>(db, `SELECT m.id FROM messages m WHERE m.user_id = ?1 AND EXISTS (SELECT 1 FROM messages r
      WHERE r.reply_to_id = m.id AND r.deleted_at IS NULL AND (r.user_id IS NULL OR r.user_id != ?1)) LIMIT ${PLACEHOLDER_MAX}`, uid),
    first<{ x: number }>(db, 'SELECT 1 AS x FROM users WHERE id = ?', uid),
  ]);
  const s: D1PreparedStatement[] = [
    stmt(db, `INSERT INTO account_purges (user_id, source, created_at, step, done_at) VALUES (?, ?, ?, 'retained', NULL)
      ON CONFLICT(user_id) DO UPDATE SET step = 'retained', done_at = NULL`, uid, source, at),
    stmt(db, `INSERT OR IGNORE INTO purge_files (key, user_id, queued_at)
      SELECT substr(url, 10), ?1, ?2 FROM (
        SELECT attachment_url AS url FROM messages WHERE user_id = ?1 AND attachment_url LIKE '/uploads/%'
        UNION SELECT avatar_url FROM users WHERE id = ?1 AND avatar_url LIKE '/uploads/%'
        UNION SELECT avatar_url FROM conversations WHERE id IN (SELECT value FROM json_each(?3)) AND avatar_url LIKE '/uploads/%')`,
      uid, at, j(doomed)),
    stmt(db, `INSERT INTO device_signup_holds (device_hash, user_id, until, created_at)
      SELECT d.device_hash, u.id, CASE WHEN u.banned_at IS NOT NULL THEN NULL ELSE u.suspended_until END, ?2
      FROM device_links d JOIN users u ON u.id = d.user_id
      WHERE u.id = ?1 AND d.exempt = 0 AND (u.banned_at IS NOT NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until > ?2))
      ON CONFLICT(device_hash) DO UPDATE SET user_id = excluded.user_id,
        until = CASE WHEN device_signup_holds.until IS NULL OR excluded.until IS NULL THEN NULL ELSE MAX(device_signup_holds.until, excluded.until) END`,
      uid, at),
    stmt(db, `UPDATE conversation_members SET role = 'owner'
      WHERE conversation_id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?1 AND role = 'owner')
        AND user_id != ?1
        AND user_id = (SELECT x.user_id FROM conversation_members x WHERE x.conversation_id = conversation_members.conversation_id
          AND x.user_id != ?1 ORDER BY x.joined_at, x.user_id LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = conversation_members.conversation_id
          AND y.role = 'owner' AND y.user_id != ?1)`, uid),
  ];
  if (doomed.length) s.push(stmt(db, 'DELETE FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND is_global = 0', j(doomed)));
  if (ph.length) {
    const pj = j(ph.map((p) => p.id));
    for (const t of MESSAGE_SIDE) s.push(stmt(db, `DELETE FROM ${t} WHERE message_id IN (SELECT value FROM json_each(?))`, pj));
    s.push(stmt(db, `UPDATE messages SET user_id = NULL, body = '', attachment_url = NULL, attachment_name = NULL, attachment_type = NULL,
      deleted_at = COALESCE(deleted_at, ?), edited_at = NULL, client_id = NULL, command = NULL, forwarded_from_id = NULL,
      pinned_at = NULL, pinned_by = NULL, moderation_status = NULL, hidden_at = NULL
      WHERE id IN (SELECT value FROM json_each(?))`, at, pj));
  }
  s.push(stmt(db, 'DELETE FROM graph_cache')); // aggregates may name the account; recomputed on the next view
  if (live) {
    s.push(stmt(db, 'DELETE FROM user_custom_roles WHERE user_id = ?', uid));
    s.push(stmt(db, 'DELETE FROM users WHERE id = ?', uid)); // FK cascades / SET NULL do the rest inside D1
  } else {
    s.push(stmt(db, 'DELETE FROM messages WHERE user_id = ?', uid));
    for (const [t, c] of USER_TABLES) s.push(stmt(db, `DELETE FROM ${t} WHERE ${c} = ?`, uid));
    for (const [t, c] of SET_NULL) s.push(stmt(db, `UPDATE ${t} SET ${c} = NULL WHERE ${c} = ?`, uid));
  }
  return { statements: s, survivors };
}

/** Of these '/uploads/<key>' URLs, the ones something still points at. */
async function stillUsed(env: Env, urls: string[]) {
  if (!urls.length) return new Set<string>();
  const rows = await all<{ url: string }>(env.DB, `SELECT attachment_url AS url FROM messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT attachment_url FROM deleted_messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM conversations WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT url FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?1))`, j(urls));
  return new Set(rows.map((r) => r.url));
}

/** Deletes stored objects in one call where the driver allows it. */
async function deleteObjects(env: Env, keys: string[]) {
  if (!keys.length) return;
  const driver = storageDriver(env);
  if (driver === 'd1') await run(env.DB, 'DELETE FROM files WHERE key IN (SELECT value FROM json_each(?))', j(keys));
  else if (driver === 'r2') { if (env.UPLOADS) await env.UPLOADS.delete(keys); }
  else await Promise.allSettled(keys.map((k) => deleteObject(env, k)));
}
const fileLimit = (env: Env) => { const d = storageDriver(env); return d === 'r2' ? R2_BATCH : d === 's3' ? S3_PER_TICK : D1_BATCH; };

/** One chunk of queued files (3 queries + 1 storage call). */
export async function purgeFilesStep(env: Env, limit = fileLimit(env)) {
  const rows = await all<{ key: string }>(env.DB, 'SELECT key FROM purge_files ORDER BY queued_at, key LIMIT ?', limit);
  if (!rows.length) return { files: 0, more: false };
  const keys = rows.map((r) => r.key);
  const valid = keys.filter((k) => LOOSE_KEY_RE.test(k));
  const used = await stillUsed(env, valid.map((k) => `/uploads/${k}`));
  // Objects first, then the queue rows: a failure repeats the chunk (deleting a missing object is a no-op).
  await deleteObjects(env, valid.filter((k) => !used.has(`/uploads/${k}`)));
  await run(env.DB, 'DELETE FROM purge_files WHERE key IN (SELECT value FROM json_each(?))', j(keys));
  return { files: keys.length, more: rows.length === limit };
}

/** Stage 2: one chunk (<= ~6 queries). Returns { did, more }. */
export async function purgeStep(env: Env) {
  const job = await first<{ user_id: number }>(env.DB,
    "SELECT user_id FROM account_purges WHERE done_at IS NULL AND step = 'retained' ORDER BY created_at, user_id LIMIT 1");
  if (job) {
    await purgeDeletedMessagesForUser(env, job.user_id);
    await run(env.DB, "UPDATE account_purges SET step = 'files' WHERE user_id = ?", job.user_id);
    return { did: 'retained', more: true };
  }
  const f = await purgeFilesStep(env);
  await run(env.DB, `UPDATE account_purges SET step = 'done', done_at = ? WHERE done_at IS NULL AND step = 'files'
    AND NOT EXISTS (SELECT 1 FROM purge_files p WHERE p.user_id = account_purges.user_id)`, now());
  const open = await first(env.DB, 'SELECT 1 AS x FROM account_purges WHERE done_at IS NULL LIMIT 1');
  return { did: f.files ? 'files' : 'idle', more: f.more || !!open };
}

// ---------- retroactive sweep ----------

type Sweep = { phase: string; cursor: string; started_at: number | null; finished_at: number | null; counts: Record<string, number> };
async function sweepState(env: Env): Promise<Sweep> {
  const row = await first<any>(env.DB, `INSERT INTO account_sweep (id) VALUES (1) ON CONFLICT(id) DO UPDATE SET id = 1 RETURNING *`);
  return { ...row, counts: JSON.parse(row?.counts || '{}') };
}
async function saveSweep(env: Env, s: Sweep, patch: Partial<Sweep>) {
  const n = { ...s, ...patch };
  await run(env.DB, 'UPDATE account_sweep SET phase = ?, cursor = ?, started_at = ?, finished_at = ?, counts = ? WHERE id = 1',
    n.phase, String(n.cursor ?? ''), n.started_at ?? null, n.finished_at ?? null, j(n.counts ?? {}));
  return n;
}
const bump = (c: Record<string, number>, k: string, n: number) => ({ ...c, [k]: (c[k] ?? 0) + n });
const nextPhase = (p: string) => SWEEP_PHASES[Math.min(SWEEP_PHASES.indexOf(p as any) + 1, SWEEP_PHASES.length - 1)];
const ORPHAN_IDS_SQL = `SELECT DISTINCT uid FROM (${[['messages', 'user_id'], ...USER_TABLES, ['deleted_messages', 'user_id']]
  .map(([t, c]) => `SELECT ${c} AS uid FROM ${t} WHERE ${c} IS NOT NULL`).join(' UNION ')})
  WHERE uid > ? AND uid NOT IN (SELECT id FROM users) ORDER BY uid LIMIT ?`;

/** One chunk of the one-time retroactive sweep (same phases as the Node server). Returns { phase, more }. */
export async function sweepStep(env: Env, at = now()) {
  let s = await sweepState(env);
  if (s.phase === 'done') return { phase: 'done', more: false };
  if (!s.started_at) s = await saveSweep(env, s, { started_at: at });
  const db = env.DB;
  switch (s.phase) {
    case 'orphans': {
      const ids = (await all<{ uid: number }>(db, ORPHAN_IDS_SQL, Number(s.cursor) || 0, SWEEP_USERS)).map((r) => r.uid);
      for (const uid of ids) {
        const { statements } = await eraseAccountStatements(env, uid, { source: 'sweep', at });
        await batch(db, statements);
      }
      const done = ids.length < SWEEP_USERS;
      s = await saveSweep(env, s, { counts: bump(s.counts, 'accounts', ids.length), ...(done ? { phase: nextPhase(s.phase), cursor: '' } : { cursor: String(ids[ids.length - 1]) }) });
      return { phase: s.phase, more: true };
    }
    case 'placeholders': {
      const r = await run(db, `DELETE FROM messages WHERE id IN (SELECT m.id FROM messages m
        WHERE m.user_id IS NULL AND m.kind = 'user' AND m.deleted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.reply_to_id = m.id AND r.deleted_at IS NULL) LIMIT ?)`, SWEEP_BATCH);
      s = await saveSweep(env, s, { counts: bump(s.counts, 'placeholders', r.changes), ...(r.changes < SWEEP_BATCH ? { phase: nextPhase(s.phase) } : {}) });
      return { phase: s.phase, more: true };
    }
    case 'conversations': {
      const ids = (await all<{ id: number }>(db, `SELECT c.id FROM conversations c WHERE c.is_global = 0 AND (
          NOT EXISTS (SELECT 1 FROM conversation_members x WHERE x.conversation_id = c.id)
          OR (c.type = 'dm' AND (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) < 2
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)))
        ORDER BY c.id LIMIT ?`, SWEEP_BATCH)).map((r) => r.id);
      if (ids.length) {
        await batch(db, [
          stmt(db, `INSERT OR IGNORE INTO purge_files (key, user_id, queued_at) SELECT substr(avatar_url, 10), NULL, ?
            FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND avatar_url LIKE '/uploads/%'`, at, j(ids)),
          stmt(db, 'DELETE FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND is_global = 0', j(ids)),
        ]);
      }
      s = await saveSweep(env, s, { counts: bump(s.counts, 'conversations', ids.length), ...(ids.length < SWEEP_BATCH ? { phase: nextPhase(s.phase) } : {}) });
      return { phase: s.phase, more: true };
    }
    case 'files': {
      // Stored files nothing references, older than SWEEP_FILE_MIN_AGE_MS. D1: the files table; R2: bucket listing;
      // S3: not listed (no listing support here), so this phase ends at once.
      const driver = storageDriver(env);
      let page: { key: string; createdAt: number }[] = [];
      let nextCursor = '';
      if (driver === 'd1') {
        const rows = await all<{ key: string; created_at: number | null }>(db,
          'SELECT key, created_at FROM files WHERE key > ? ORDER BY key LIMIT ?', String(s.cursor || ''), SWEEP_BATCH);
        page = rows.map((r) => ({ key: r.key, createdAt: Number(r.created_at ?? 0) }));
        nextCursor = rows.length === SWEEP_BATCH ? rows[rows.length - 1].key : '';
      } else if (driver === 'r2' && env.UPLOADS) {
        const l = await env.UPLOADS.list({ limit: SWEEP_BATCH, cursor: s.cursor || undefined });
        page = l.objects.map((o) => ({ key: o.key, createdAt: o.uploaded.getTime() }));
        nextCursor = l.truncated ? l.cursor : '';
      }
      const old = page.filter((e) => LOOSE_KEY_RE.test(e.key) && e.createdAt < at - SWEEP_FILE_MIN_AGE_MS);
      const used = await stillUsed(env, old.map((e) => `/uploads/${e.key}`));
      const unused = old.filter((e) => !used.has(`/uploads/${e.key}`)).map((e) => e.key);
      if (unused.length) {
        await run(db, 'INSERT OR IGNORE INTO purge_files (key, user_id, queued_at) SELECT value, NULL, ? FROM json_each(?)', at, j(unused));
      }
      s = await saveSweep(env, s, {
        counts: bump(s.counts, 'files', unused.length),
        ...(nextCursor ? { cursor: nextCursor } : { phase: 'done', cursor: '', finished_at: at }),
      });
      return { phase: s.phase, more: !!nextCursor || unused.length > 0 };
    }
    default:
      await saveSweep(env, s, { phase: 'done', finished_at: at });
      return { phase: 'done', more: false };
  }
}

/** Owner status view (same JSON as the Node server). */
export async function purgeStatus(env: Env) {
  const [jobs, files, s] = await Promise.all([
    first<any>(env.DB, `SELECT COUNT(*) FILTER (WHERE done_at IS NULL) AS pending, COUNT(*) FILTER (WHERE done_at IS NOT NULL) AS done,
      MAX(done_at) AS lastDoneAt FROM account_purges`),
    first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM purge_files'),
    sweepState(env),
  ]);
  return {
    jobs: { pending: Number(jobs?.pending ?? 0), done: Number(jobs?.done ?? 0), lastDoneAt: jobs?.lastDoneAt ?? null },
    filesQueued: Number(files?.n ?? 0),
    sweep: { phase: s.phase, done: s.phase === 'done', startedAt: s.started_at ?? null, finishedAt: s.finished_at ?? null, counts: s.counts },
  };
}

/** One alarm tick: a purge chunk, else a sweep chunk. Returns ms until the next tick is wanted (null = idle). */
export async function accountPurgeTick(env: Env): Promise<number | null> {
  // D1 free tier: 5M rows read/day. The retroactive sweep's orphan scan reads whole tables, so it no longer runs
  // from the alarm (it burned the daily read quota looping every 2 s). Purge chunks run every 30 s while there is work.
  // Accounts whose week on hold is over (account-holds.ts) are erased here, one per tick.
  const { eraseDueAccount } = await import('./account-holds');
  if (await eraseDueAccount(env)) return 5_000;
  const p = await purgeStep(env);
  return p.more ? 30_000 : null;
}
