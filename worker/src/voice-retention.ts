// ---- media ---- Voice message auto-delete (setting voice_retention_hours; 0 = keep forever). Called from ChatHub.alarm().
import type { Env } from './env';
import { all, batch, now } from './db';
import { getAllSettings } from './settings';
import { emitMessages } from './moderation';
import { uploadKeyOf, removeUploadObjects, clearAttachmentStatements } from './media-cleanup';

export const VOICE_BATCH = 25;
export const VOICE_INTERVAL_MS = 10 * 60_000; // re-check cadence while retention is on (always < 30 min)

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
  const keys = due.map((r) => uploadKeyOf(r.attachment_url)).filter((k): k is string => !!k);
  await removeUploadObjects(env, keys);
  const ids = due.map((r) => r.id);
  const { statements } = await clearAttachmentStatements(env, ids, { at, always: true });
  await batch(env.DB, statements);
  try { await emitMessages(env, due.map((r) => r.id)); } catch (err) { console.warn('[voice] emit failed', (err as Error)?.message); }
  return { retention: true, more, removed: due.length };
}
