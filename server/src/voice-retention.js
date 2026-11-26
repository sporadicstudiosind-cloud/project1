// ---- media ---- Voice message auto-delete (setting voice_retention_hours; 0 = keep forever).
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { getSetting } from './settings.js';
import { UPLOAD_DIR } from './app.js';
import { emitMessageToMembers } from './serialize.js';

const now = () => Date.now();
const BATCH = 200;

/** Soft-deletes expired voice messages (and removes their files). Returns how many were removed. */
export function sweepVoiceRetention(io, at = now()) {
  const hours = Number(getSetting('voice_retention_hours')) || 0;
  if (hours <= 0) return 0;
  const cutoff = at - hours * 3600e3;
  const rows = db.prepare(`SELECT id, conversation_id, attachment_url FROM messages
    WHERE deleted_at IS NULL AND attachment_type LIKE 'audio/%' AND created_at < ? ORDER BY id LIMIT ?`).all(cutoff, BATCH);
  for (const row of rows) {
    const m = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(row.attachment_url || '');
    if (m) { try { fs.unlinkSync(path.join(UPLOAD_DIR, m[1])); } catch { /* already gone */ } }
    db.prepare(`UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL WHERE id = ?`)
      .run(at, row.id);
    db.prepare('DELETE FROM reactions WHERE message_id = ?').run(row.id);
    emitMessageToMembers(io, row.conversation_id, 'message:updated', row.id);
  }
  return rows.length;
}

let timer = null;
export function startVoiceRetentionSweeper(io) {
  if (timer) return;
  timer = setInterval(() => { try { sweepVoiceRetention(io); } catch (e) { console.warn('[voice] sweep failed', e?.message); } }, 10 * 60e3);
  timer.unref?.();
}
