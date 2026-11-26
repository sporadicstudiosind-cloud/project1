// ---- media ---- Voice message auto-delete (setting voice_retention_hours; 0 = keep forever). Called from ChatHub.alarm().
import type { Env } from './env';
import { all, run, batch, stmt, now } from './db';
import { getAllSettings } from './settings';
import { deleteObject, storageDriver } from './storage';
import { emitMessages } from './moderation';

export const VOICE_BATCH = 25;
export const VOICE_INTERVAL_MS = 10 * 60_000; // re-check cadence while retention is on (always < 30 min)
const KEY_RE = /^\/uploads\/([A-Za-z0-9._-]+)$/;

/**
 * Deletes up to VOICE_BATCH expired voice messages: file blobs removed, messages soft-deleted like a normal delete,
 * message:updated emitted. Returns { retention: whether the sweeper is on, more: whether expired clips remain }.
 * Query budget: settings (cached/1) + select + 1-2 deletes + 1 batch + emitMessages (~5) <= 10.
 */
export async function sweepVoice(env: Env, at = now()): Promise<{ retention: boolean; more: boolean; removed: number }> {
  const hours = Number((await getAllSettings(env)).voice_retention_hours) || 0;
  if (hours <= 0) return { retention: false, more: false, removed: 0 };
  const cutoff = at - hours * 3600_000;
  const rows = await all<{ id: number; attachment_url: string | null }>(env.DB,
    `SELECT id, attachment_url FROM messages
      WHERE deleted_at IS NULL AND attachment_type LIKE 'audio/%' AND created_at < ? ORDER BY id LIMIT ?`, cutoff, VOICE_BATCH + 1);
  const more = rows.length > VOICE_BATCH;
  const due = rows.slice(0, VOICE_BATCH);
  if (!due.length) return { retention: true, more: false, removed: 0 };
  const keys = due.map((r) => KEY_RE.exec(r.attachment_url ?? '')?.[1]).filter((k): k is string => !!k);
  if (keys.length) {
    if (storageDriver(env) === 'd1') {
      await run(env.DB, 'DELETE FROM files WHERE key IN (SELECT value FROM json_each(?))', JSON.stringify(keys));
    } else {
      await Promise.allSettled(keys.map((k) => deleteObject(env, k)));
    }
  }
  const ids = JSON.stringify(due.map((r) => r.id));
  await batch(env.DB, [
    stmt(env.DB, `UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL
      WHERE id IN (SELECT value FROM json_each(?))`, at, ids),
    stmt(env.DB, 'DELETE FROM reactions WHERE message_id IN (SELECT value FROM json_each(?))', ids),
  ]);
  try { await emitMessages(env, due.map((r) => r.id)); } catch (err) { console.warn('[voice] emit failed', (err as Error)?.message); }
  return { retention: true, more, removed: due.length };
}
