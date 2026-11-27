// ---- media ---- Voice message auto-delete (setting voice_retention_hours; 0 = keep forever).
import { db } from './db.js';
import { getSetting } from './settings.js';
import { uploadKeyOf, removeUploadFile, clearMessageAttachments, emitMessages } from './media-cleanup.js';

const now = () => Date.now();
const BATCH = 200;

/** Soft-deletes expired voice messages (and removes their files). Returns how many were removed. */
export function sweepVoiceRetention(io, at = now()) {
  const hours = Number(getSetting('voice_retention_hours')) || 0;
  if (hours <= 0) return 0;
  const cutoff = at - hours * 3600e3;
  const rows = db.prepare(`SELECT id, attachment_url FROM messages
    WHERE deleted_at IS NULL AND attachment_type LIKE 'audio/%' AND created_at < ? ORDER BY id LIMIT ?`).all(cutoff, BATCH);
  if (!rows.length) return 0;
  for (const row of rows) {
    const key = uploadKeyOf(row.attachment_url);
    if (key) removeUploadFile(key);
  }
  const { touched } = clearMessageAttachments(rows.map((r) => r.id), { at, always: true });
  emitMessages(io, touched);
  return rows.length;
}

let timer = null;
export function startVoiceRetentionSweeper(io) {
  if (timer) return;
  timer = setInterval(() => { try { sweepVoiceRetention(io); } catch (e) { console.warn('[voice] sweep failed', e?.message); } }, 10 * 60e3);
  timer.unref?.();
}
