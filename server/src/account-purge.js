// ---- account purge ---- Complete account deletion (self-delete and admin delete) plus a one-time retroactive sweep.
// Mirrored in worker/src/account-purge.ts (schema: worker/migrations/0033_account_purge.sql).
//
// Two stages, so the request that deletes an account does a fixed amount of work however much the account posted:
//   1. eraseAccount(uid) runs inside the deleting request, in one transaction:
//      - queues the account's stored files (message attachments, avatar, photos of groups that are about to go) in
//        purge_files, and records an account_purges job;
//      - keeps a device sign-up hold for a banned/suspended account (device_signup_holds), so deleting the account
//        does not lift the pause on new sign-ups from its devices. device_bans rows are never touched;
//      - hands each group the account owned to its longest-standing remaining member (same rule as before), drops
//        groups with nobody left and DMs where the other person never wrote anything;
//      - turns each of its messages that someone else replied to into a content-free placeholder (user_id NULL, no
//        text, no attachment, deleted) so those replies still show "deleted" in their quote;
//      - deletes the users row. Foreign keys remove everything else: messages (FTS + message_count triggers keep
//        counters right), reactions, poll votes, stars, bookmarks, mentions, polls, edit history, scheduled messages,
//        push subscriptions, device links, memberships, blocks, custom role assignments, suggestion votes, staff notes
//        and moderation flags about the account. Staff-authored rows (audit log, flags they reviewed, invites) stay
//        with the author set to NULL, as before; audit rows ABOUT the account keep its id and name.
//   2. purgeStep() runs from a timer (Node) / the ChatHub alarm (Worker) in small chunks until nothing is left:
//      the account's kept deleted messages (purgeDeletedMessagesForUser from deleted-messages.js), then the queued
//      files, removed only when nothing else (e.g. someone's forwarded copy) still points at them. Idempotent:
//      every step can be re-run, a crash just repeats the last chunk.
// sweepStep() is the retroactive clean-up (runs once, in chunks, then stays done): content of user ids that no longer
// exist (erased the same way), reply placeholders nothing points at, conversations nobody is left in, and stored files
// nothing references any more (older than SWEEP_FILE_MIN_AGE_MS, which is where earlier deleted accounts' uploads ended
// up when their messages were cascade-deleted).
import { db, now, tx } from './db.js';
import { removeUploadFile } from './media-cleanup.js';
import { diskEntries } from './storage-admin.js';
import { purgeDeletedMessagesForUser } from './deleted-messages.js'; // also creates deleted_messages

db.exec(`CREATE TABLE IF NOT EXISTS account_purges (
  user_id INTEGER PRIMARY KEY,                 -- no FK: the users row is gone
  source TEXT NOT NULL DEFAULT 'self',         -- 'self' | 'admin' | 'sweep'
  created_at INTEGER NOT NULL,
  step TEXT NOT NULL DEFAULT 'retained',       -- 'retained' (kept deletes next) -> 'files' -> 'done'
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_account_purges_open ON account_purges(done_at, created_at);
CREATE TABLE IF NOT EXISTS purge_files (
  key TEXT PRIMARY KEY,                        -- upload key (file name in the upload dir)
  user_id INTEGER,                             -- account it was queued for; NULL = found by the retroactive sweep
  queued_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_purge_files_user ON purge_files(user_id);
CREATE TABLE IF NOT EXISTS account_sweep (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL DEFAULT 'orphans',
  cursor TEXT NOT NULL DEFAULT '',
  started_at INTEGER,
  finished_at INTEGER,
  counts TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_flags_message ON moderation_flags(message_id) WHERE message_id IS NOT NULL;`);

export const FILE_BATCH = 200;          // files per purge step
export const SWEEP_BATCH = 500;         // rows per sweep step
export const SWEEP_USERS = 10;          // orphan accounts erased per sweep step
export const SWEEP_FILE_MIN_AGE_MS = 7 * 86_400_000; // never sweep a file younger than this (it may be about to be sent)
export const SWEEP_PHASES = ['orphans', 'placeholders', 'conversations', 'files', 'done'];
const PLACEHOLDER_MAX = 5000;
const LOOSE_KEY_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const j = (v) => JSON.stringify(v);

/** Tables keyed by user id. FK cascades clear them for a real account; the sweep deletes them explicitly for orphans. */
export const USER_TABLES = [
  ['reactions', 'user_id'], ['poll_votes', 'user_id'], ['stars', 'user_id'], ['bookmarks', 'user_id'],
  ['message_mentions', 'user_id'], ['suggestion_votes', 'user_id'], ['push_subscriptions', 'user_id'],
  ['scheduled_messages', 'user_id'], ['user_custom_roles', 'user_id'], ['user_notes', 'user_id'],
  ['moderation_flags', 'user_id'], ['blocks', 'blocker_id'], ['blocks', 'blocked_id'], ['device_links', 'user_id'],
  ['conversation_members', 'user_id'], ['group_bans', 'user_id'], ['referrals', 'invitee_id'], ['referrals', 'inviter_id'], ['credit_ledger', 'user_id'],
];
/** Author/actor columns that an account delete sets to NULL (ON DELETE SET NULL); explicit for orphans. */
const SET_NULL = [
  ['moderation_flags', 'reporter_id'], ['moderation_flags', 'reviewed_by'], ['message_edits', 'editor_id'],
  ['custom_emoji', 'created_by'], ['conversations', 'created_by'], ['invites', 'created_by'],
  ['user_custom_roles', 'assigned_by'], ['user_notes', 'admin_id'], ['audit_log', 'admin_id'],
];
/** Message side tables that a placeholder must not keep. */
const MESSAGE_SIDE = ['reactions', 'stars', 'bookmarks', 'message_mentions', 'polls', 'message_edits', 'suggestion_votes'];

const tableNames = () => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));

/**
 * Stage 1 (see the header). Works for a live account and for an id whose users row is already gone (orphan content).
 * Safe inside tx(). Returns the ids of conversations that still exist and that the account was in (refresh their members).
 */
export function eraseAccount(uid, { source = 'self', at = now() } = {}) {
  return tx(() => {
    const have = tableNames();
    const memberOf = db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?').all(uid).map((r) => r.conversation_id);
    // Conversations to drop: groups nobody else is in, and DMs where nobody else ever wrote (not even a system line).
    const doomed = db.prepare(`SELECT c.id FROM conversations c
      WHERE c.is_global = 0 AND c.id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?1)
        AND (NOT EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = c.id AND y.user_id != ?1)
          OR (c.type = 'dm' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND (m.user_id IS NULL OR m.user_id != ?1))))`)
      .all(uid).map((r) => r.id);

    db.prepare(`INSERT INTO account_purges (user_id, source, created_at, step, done_at) VALUES (?, ?, ?, 'retained', NULL)
      ON CONFLICT(user_id) DO UPDATE SET step = 'retained', done_at = NULL`).run(uid, source, at);
    // Stored files: every attachment the account sent, its avatar, and the photo of each group that is about to go.
    db.prepare(`INSERT OR IGNORE INTO purge_files (key, user_id, queued_at)
      SELECT substr(url, 10), ?1, ?2 FROM (
        SELECT attachment_url AS url FROM messages WHERE user_id = ?1 AND attachment_url LIKE '/uploads/%'
        UNION SELECT avatar_url FROM users WHERE id = ?1 AND avatar_url LIKE '/uploads/%'
        UNION SELECT avatar_url FROM conversations WHERE id IN (SELECT value FROM json_each(?3)) AND avatar_url LIKE '/uploads/%')`)
      .run(uid, at, j(doomed));
    // Device sign-up pause survives the account (a suspended user can't self-delete to sign up again).
    db.prepare(`INSERT INTO device_signup_holds (device_hash, user_id, until, created_at)
      SELECT d.device_hash, u.id, CASE WHEN u.banned_at IS NOT NULL THEN NULL ELSE u.suspended_until END, ?2
      FROM device_links d JOIN users u ON u.id = d.user_id
      WHERE u.id = ?1 AND d.exempt = 0 AND (u.banned_at IS NOT NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until > ?2))
      ON CONFLICT(device_hash) DO UPDATE SET user_id = excluded.user_id,
        until = CASE WHEN device_signup_holds.until IS NULL OR excluded.until IS NULL THEN NULL ELSE MAX(device_signup_holds.until, excluded.until) END`)
      .run(uid, at);
    // Groups it owned: the longest-standing other member becomes owner when no other owner remains (existing rule).
    db.prepare(`UPDATE conversation_members SET role = 'owner'
      WHERE conversation_id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?1 AND role = 'owner')
        AND user_id != ?1
        AND user_id = (SELECT x.user_id FROM conversation_members x WHERE x.conversation_id = conversation_members.conversation_id
          AND x.user_id != ?1 ORDER BY x.joined_at, x.user_id LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM conversation_members y WHERE y.conversation_id = conversation_members.conversation_id
          AND y.role = 'owner' AND y.user_id != ?1)`).run(uid);
    if (doomed.length) db.prepare('DELETE FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND is_global = 0').run(j(doomed));

    // Replied-to messages become content-free placeholders, so the replies keep a "deleted message" quote.
    const ph = db.prepare(`SELECT m.id FROM messages m WHERE m.user_id = ?1 AND EXISTS (SELECT 1 FROM messages r
      WHERE r.reply_to_id = m.id AND r.deleted_at IS NULL AND (r.user_id IS NULL OR r.user_id != ?1)) LIMIT ${PLACEHOLDER_MAX}`)
      .all(uid).map((r) => r.id);
    if (ph.length) {
      const pj = j(ph);
      for (const t of MESSAGE_SIDE) if (have.has(t)) db.prepare(`DELETE FROM ${t} WHERE message_id IN (SELECT value FROM json_each(?))`).run(pj);
      db.prepare(`UPDATE messages SET user_id = NULL, body = '', attachment_url = NULL, attachment_name = NULL, attachment_type = NULL,
        deleted_at = COALESCE(deleted_at, ?), edited_at = NULL, client_id = NULL, command = NULL, forwarded_from_id = NULL,
        pinned_at = NULL, pinned_by = NULL, moderation_status = NULL, hidden_at = NULL
        WHERE id IN (SELECT value FROM json_each(?))`).run(at, pj);
    }

    const live = !!db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(uid);
    if (live) {
      db.prepare('DELETE FROM users WHERE id = ?').run(uid); // FK cascades / SET NULL do the rest
    } else {
      // Orphan content (no users row, so no cascade): same effect, explicitly.
      db.prepare('DELETE FROM messages WHERE user_id = ?').run(uid);
      for (const [t, c] of USER_TABLES) if (have.has(t)) db.prepare(`DELETE FROM ${t} WHERE ${c} = ?`).run(uid);
      for (const [t, c] of SET_NULL) if (have.has(t)) db.prepare(`UPDATE ${t} SET ${c} = NULL WHERE ${c} = ?`).run(uid);
    }
    const gone = new Set(doomed);
    return memberOf.filter((cid) => !gone.has(cid));
  });
}

/** Of these '/uploads/<key>' URLs, the ones something still points at (a message, a kept delete, an avatar, an emoji). */
function stillUsed(urls) {
  if (!urls.length) return new Set();
  return new Set(db.prepare(`SELECT attachment_url AS url FROM messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT attachment_url FROM deleted_messages WHERE attachment_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT avatar_url FROM conversations WHERE avatar_url IN (SELECT value FROM json_each(?1))
    UNION SELECT url FROM custom_emoji WHERE url IN (SELECT value FROM json_each(?1))`).all(j(urls)).map((r) => r.url));
}

/** Removes one chunk of queued files (unless still used). Returns { files, removed, more }. */
export function purgeFilesStep(limit = FILE_BATCH) {
  const rows = db.prepare('SELECT key FROM purge_files ORDER BY queued_at, key LIMIT ?').all(limit);
  if (!rows.length) return { files: 0, removed: 0, more: false };
  const keys = rows.map((r) => r.key);
  const valid = keys.filter((k) => LOOSE_KEY_RE.test(k));
  const used = stillUsed(valid.map((k) => `/uploads/${k}`));
  let removed = 0;
  for (const k of valid) if (!used.has(`/uploads/${k}`) && removeUploadFile(k) != null) removed++;
  db.prepare('DELETE FROM purge_files WHERE key IN (SELECT value FROM json_each(?))').run(j(keys));
  return { files: keys.length, removed, more: rows.length === limit };
}

/**
 * Stage 2: one chunk of work. Order: one job's kept deleted messages, else a chunk of queued files; then jobs whose
 * files are all gone are marked done. Returns { did, more } (more = call again soon).
 */
export function purgeStep({ fileLimit = FILE_BATCH } = {}) {
  const job = db.prepare("SELECT user_id FROM account_purges WHERE done_at IS NULL AND step = 'retained' ORDER BY created_at, user_id LIMIT 1").get();
  if (job) {
    purgeDeletedMessagesForUser(job.user_id);
    db.prepare("UPDATE account_purges SET step = 'files' WHERE user_id = ?").run(job.user_id);
    return { did: 'retained', more: true };
  }
  const f = purgeFilesStep(fileLimit);
  const t = now();
  db.prepare(`UPDATE account_purges SET step = 'done', done_at = ? WHERE done_at IS NULL AND step = 'files'
    AND NOT EXISTS (SELECT 1 FROM purge_files p WHERE p.user_id = account_purges.user_id)`).run(t);
  const open = !!db.prepare('SELECT 1 AS x FROM account_purges WHERE done_at IS NULL LIMIT 1').get();
  return { did: f.files ? 'files' : 'idle', more: f.more || open, removed: f.removed };
}

// ---------- retroactive sweep ----------

function sweepState() {
  db.prepare('INSERT OR IGNORE INTO account_sweep (id, phase, cursor, started_at, counts) VALUES (1, ?, ?, NULL, ?)').run('orphans', '', '{}');
  const s = db.prepare('SELECT * FROM account_sweep WHERE id = 1').get();
  return { ...s, counts: JSON.parse(s.counts || '{}') };
}
function saveSweep(s, patch) {
  const next = { ...s, ...patch };
  db.prepare('UPDATE account_sweep SET phase = ?, cursor = ?, started_at = ?, finished_at = ?, counts = ? WHERE id = 1')
    .run(next.phase, String(next.cursor ?? ''), next.started_at ?? null, next.finished_at ?? null, j(next.counts ?? {}));
  return next;
}
const bump = (counts, key, n) => ({ ...counts, [key]: (counts[key] ?? 0) + n });
const nextPhase = (p) => SWEEP_PHASES[Math.min(SWEEP_PHASES.indexOf(p) + 1, SWEEP_PHASES.length - 1)];

/** User ids that own content but have no users row (any table keyed by user id, plus kept deleted messages). */
function orphanIdsSql(have) {
  const parts = [['messages', 'user_id'], ...USER_TABLES, ['deleted_messages', 'user_id']]
    .filter(([t]) => have.has(t)).map(([t, c]) => `SELECT ${c} AS uid FROM ${t} WHERE ${c} IS NOT NULL`);
  return `SELECT DISTINCT uid FROM (${parts.join(' UNION ')}) WHERE uid > ? AND uid NOT IN (SELECT id FROM users) ORDER BY uid LIMIT ?`;
}

/**
 * One chunk of the retroactive sweep. Returns { phase, more }. Once phase is 'done' it is a single cheap read.
 * Phases: orphans (erase content of user ids that no longer exist) -> placeholders (reply placeholders with no live
 * reply left) -> conversations (non-global chats with nobody in them; DMs with one member left and no messages) ->
 * files (stored files nothing references, older than SWEEP_FILE_MIN_AGE_MS, queued for purgeFilesStep) -> done.
 */
export function sweepStep({ at = now() } = {}) {
  let s = sweepState();
  if (s.phase === 'done') return { phase: 'done', more: false };
  if (!s.started_at) s = saveSweep(s, { started_at: at });
  const have = tableNames();
  switch (s.phase) {
    case 'orphans': {
      const ids = db.prepare(orphanIdsSql(have)).all(Number(s.cursor) || 0, SWEEP_USERS).map((r) => r.uid);
      for (const uid of ids) eraseAccount(uid, { source: 'sweep', at });
      if (have.has('deleted_messages')) for (const uid of ids) purgeDeletedMessagesForUser(uid);
      const done = ids.length < SWEEP_USERS;
      s = saveSweep(s, { counts: bump(s.counts, 'accounts', ids.length), ...(done ? { phase: nextPhase(s.phase), cursor: '' } : { cursor: ids[ids.length - 1] }) });
      return { phase: s.phase, more: true };
    }
    case 'placeholders': {
      const r = db.prepare(`DELETE FROM messages WHERE id IN (SELECT m.id FROM messages m
        WHERE m.user_id IS NULL AND m.kind = 'user' AND m.deleted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.reply_to_id = m.id AND r.deleted_at IS NULL) LIMIT ?)`).run(SWEEP_BATCH);
      const n = Number(r.changes);
      s = saveSweep(s, { counts: bump(s.counts, 'placeholders', n), ...(n < SWEEP_BATCH ? { phase: nextPhase(s.phase) } : {}) });
      return { phase: s.phase, more: true };
    }
    case 'conversations': {
      const ids = db.prepare(`SELECT c.id FROM conversations c WHERE c.is_global = 0 AND (
          NOT EXISTS (SELECT 1 FROM conversation_members x WHERE x.conversation_id = c.id)
          OR (c.type = 'dm' AND (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) < 2
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)))
        ORDER BY c.id LIMIT ?`).all(SWEEP_BATCH).map((r) => r.id);
      if (ids.length) {
        tx(() => {
          db.prepare(`INSERT OR IGNORE INTO purge_files (key, user_id, queued_at) SELECT substr(avatar_url, 10), NULL, ?
            FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND avatar_url LIKE '/uploads/%'`).run(at, j(ids));
          db.prepare('DELETE FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND is_global = 0').run(j(ids));
        });
      }
      s = saveSweep(s, { counts: bump(s.counts, 'conversations', ids.length), ...(ids.length < SWEEP_BATCH ? { phase: nextPhase(s.phase) } : {}) });
      return { phase: s.phase, more: true };
    }
    case 'files': {
      // The upload directory, in key order from the cursor (Node keeps no file table; mtime is the upload date).
      const cursor = String(s.cursor || '');
      const page = diskEntries().filter((e) => e.key > cursor).sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, SWEEP_BATCH);
      const old = page.filter((e) => e.createdAt < at - SWEEP_FILE_MIN_AGE_MS);
      const used = stillUsed(old.map((e) => `/uploads/${e.key}`));
      const unused = old.filter((e) => !used.has(`/uploads/${e.key}`));
      if (unused.length) {
        db.prepare(`INSERT OR IGNORE INTO purge_files (key, user_id, queued_at) SELECT value, NULL, ? FROM json_each(?)`)
          .run(at, j(unused.map((e) => e.key)));
      }
      const done = page.length < SWEEP_BATCH;
      s = saveSweep(s, {
        counts: bump(s.counts, 'files', unused.length),
        ...(done ? { phase: 'done', cursor: '', finished_at: at } : { cursor: page[page.length - 1].key }),
      });
      return { phase: s.phase, more: !done || unused.length > 0 };
    }
    default:
      saveSweep(s, { phase: 'done', finished_at: at });
      return { phase: 'done', more: false };
  }
}

/** Owner status view: open/finished jobs, queued files and the sweep's progress. No names, no content. */
export function purgeStatus() {
  const jobs = db.prepare(`SELECT COUNT(*) FILTER (WHERE done_at IS NULL) AS pending, COUNT(*) FILTER (WHERE done_at IS NOT NULL) AS done,
    MAX(done_at) AS lastDoneAt FROM account_purges`).get();
  const files = db.prepare('SELECT COUNT(*) AS n FROM purge_files').get().n;
  const s = sweepState();
  return {
    jobs: { pending: Number(jobs.pending ?? 0), done: Number(jobs.done ?? 0), lastDoneAt: jobs.lastDoneAt ?? null },
    filesQueued: Number(files),
    sweep: { phase: s.phase, done: s.phase === 'done', startedAt: s.started_at ?? null, finishedAt: s.finished_at ?? null, counts: s.counts },
  };
}

/** Runs purge + sweep steps until there is nothing left or `maxSteps` is reached (tests, and each timer tick). */
export function drainAccountPurges(maxSteps = 1000) {
  let steps = 0;
  while (steps < maxSteps) {
    steps++;
    if (purgeStep().more) continue;
    if (sweepStep().more) continue;
    break;
  }
  return steps;
}

// ---------- timers (Node's equivalent of the worker's ChatHub alarm step) ----------

let timer = null;
let kickTimer = null;
const STEPS_PER_TICK = 50;
/** Chunks per tick, so a huge backlog never blocks the event loop for long. */
function tick() {
  try { drainAccountPurges(STEPS_PER_TICK); } catch (e) { console.warn('[account-purge] step failed', e?.message); }
}
/** Starts the purge soon after an account delete (no-op until startAccountPurgeSweeper ran, e.g. in tests). */
export function kickAccountPurge() {
  if (!timer || kickTimer) return;
  kickTimer = setTimeout(() => { kickTimer = null; tick(); }, 250);
  kickTimer.unref?.();
}
export function startAccountPurgeSweeper() {
  if (timer) return;
  timer = setInterval(tick, 5 * 60e3);
  timer.unref?.();
  setTimeout(tick, 20e3).unref?.();
}
// ---- end account purge ----
