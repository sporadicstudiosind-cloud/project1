import { isTrivial } from './severe-filter.js';
import { db, tx, now } from './db.js';
import { getSetting, audit } from './settings.js';
import { serializeMessage, toMe, toPublicUser, emitMessageToMembers } from './serialize.js';
import { emitToConversation, emitToUser } from './socket.js';
import {
  ModerationError, CATEGORIES, classifyBatch, parseBatchOutput, anyProviderConfigured, providerStatus,
} from './ai-providers.js';

// AI moderation on free providers (OpenRouter free models / Google AI Studio). Fail-open: if no provider can
// classify right now, messages stay visible and wait as 'pending' in a backlog that is drained as quota frees up.

export { ModerationError, CATEGORIES };

let moderationIo = null;
export function setModerationIo(io) {
  moderationIo = io;
  startSweeper();
}

export function isModerationActive() {
  return !!getSetting('moderation_enabled') && anyProviderConfigured();
}

/** Back-compat helper (single message, single verdict). */
export function parseModelOutput(raw) {
  return parseBatchOutput(raw, [0]).get(0);
}

/** Classify one text immediately (used by block mode and the admin connection test). Throws ModerationError. */
export async function classifyText(text, { provider } = {}) {
  if (!anyProviderConfigured()) throw new ModerationError('No AI provider API key is configured', 0, { retryable: false });
  const { verdicts, provider: used, model } = await classifyBatch([{ id: 1, text: String(text ?? '') }], { only: provider });
  const v = verdicts.get(1);
  if (!v) throw new ModerationError('Model reply did not include a verdict');
  return { ...v, provider: used, model };
}

function serializeFlag(flagId) {
  const f = db.prepare('SELECT * FROM moderation_flags WHERE id = ?').get(flagId);
  if (!f) return null;
  const msg = f.message_id != null ? db.prepare('SELECT hidden_at FROM messages WHERE id = ?').get(f.message_id) : null;
  let categories = [];
  try { categories = JSON.parse(f.categories); } catch { /* keep [] */ }
  return {
    id: f.id,
    messageId: f.message_id,
    conversationId: f.conversation_id,
    // Staff-only payload: name-held accounts show their real name here.
    user: toPublicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(f.user_id), { reveal: true }),
    reporter: f.reporter_id != null ? toPublicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(f.reporter_id), { reveal: true }) : null,
    body: f.message_body,
    categories,
    severity: f.severity,
    reason: f.reason,
    source: f.source,
    model: f.model,
    status: f.status,
    reviewedBy: f.reviewed_by,
    reviewedAt: f.reviewed_at,
    createdAt: f.created_at,
    messageHidden: msg?.hidden_at != null,
  };
}
export { serializeFlag };

/** Strikes = non-dismissed flags with severity above low. Open reports do not count until upheld. */
export function recomputeStrikes(userId) {
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM moderation_flags
    WHERE user_id = ? AND status != 'dismissed' AND severity != 'low'
      AND (source != 'report' OR status = 'upheld') AND (model IS NULL OR model NOT LIKE 'name-check%')`).get(userId);
  db.prepare('UPDATE users SET strikes = ? WHERE id = ?').run(n, userId);
  return n;
}

function applyThresholds(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return;
  const t = Date.now();
  const strikeThreshold = Number(getSetting('strike_threshold')) || 0;
  const banThreshold = Number(getSetting('ban_threshold')) || 0;
  const hours = Number(getSetting('suspension_hours')) || 24;

  if (strikeThreshold > 0 && user.strikes >= strikeThreshold) {
    const until = t + hours * 3600e3;
    const wasSuspended = user.suspended_until > t;
    if (!(user.suspended_until > until)) {
      db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(until, userId);
      if (!wasSuspended) audit(null, 'auto_suspend', 'user', userId, { strikes: user.strikes });
    }
  }
  if (banThreshold > 0 && user.strikes >= banThreshold && !user.banned_at) {
    db.prepare(`UPDATE users SET banned_at = ?, ban_reason = 'Automatic: too many moderation strikes',
      token_version = token_version + 1 WHERE id = ?`).run(t, userId);
    audit(null, 'auto_ban', 'user', userId, { strikes: user.strikes });
    try { moderationIo?.in('user:' + userId).disconnectSockets(true); } catch { /* ignore */ }
  }
  emitToUser(moderationIo, userId, 'account:updated', toMe(db.prepare('SELECT * FROM users WHERE id = ?').get(userId)));
}

/**
 * Records a flag. source 'ai' or 'admin': hides the message (unless low severity or hide_flagged is off),
 * recounts strikes and applies thresholds. source 'report': records only (no hide, no strike).
 * `silent` skips the conversation-room message:updated (the caller emits message:new itself).
 */
export function flagMessage({
  messageId = null, userId, conversationId = null, body = '', categories = [], severity = 'medium',
  reason = '', source = 'ai', reporterId = null, model = null, silent = false,
  hide: hideOverride, // ---- image scan ---- explicit hide decision (default: hide unless low severity or hide_flagged is off)
}) {
  const isReport = source === 'report';
  // The review queue is open to mods, so nothing said in #court may be copied into it.
  if (conversationId != null && db.prepare('SELECT global_kind FROM conversations WHERE id = ?').get(conversationId)?.global_kind === 'court') return null;
  const hide = !isReport && (hideOverride ?? (severity !== 'low' && !!getSetting('hide_flagged')));
  const flagId = tx(() => {
    const info = db.prepare(`INSERT INTO moderation_flags
      (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, model, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`).run(
      messageId, userId, conversationId, body, JSON.stringify([...categories]), severity,
      String(reason).slice(0, 500), source, reporterId, model, now(),
    );
    if (messageId != null && !isReport) {
      db.prepare(`UPDATE messages SET moderation_status = 'flagged',
        hidden_at = CASE WHEN ? = 1 AND hidden_at IS NULL THEN ? ELSE hidden_at END WHERE id = ?`)
        .run(hide ? 1 : 0, now(), messageId);
    }
    recomputeStrikes(userId);
    return Number(info.lastInsertRowid);
  });

  if (!isReport) applyThresholds(userId);
  if (messageId != null && !isReport && !silent) emitMessageUpdated(messageId);
  const flag = serializeFlag(flagId);
  moderationIo?.to('staff').emit('moderation:flag', flag);
  return flag;
}

// Per-member serialization so viewer-specific fields (starred, poll `mine`, own hidden text) stay correct.
function emitMessageUpdated(messageId) {
  const row = db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(messageId);
  if (row) emitMessageToMembers(moderationIo, row.conversation_id, 'message:updated', messageId);
}

function logError(messageId, err) {
  console.warn(`[moderation] message ${messageId} not classified: ${err?.message ?? 'unknown error'}`);
}

// ---- batched backlog ------------------------------------------------------------------------------
// Source of truth is the DB: every message with moderation_status 'pending' is in the backlog. New messages
// trigger a debounced sweep; a periodic sweep recovers after restarts, cooldowns and quota resets.

const MAX_ATTEMPTS = 3;            // a message the model keeps omitting from replies is marked 'error'
const BACKLOG_MAX_AGE_MS = 7 * 24 * 3600e3;
const attempts = new Map();        // messageId -> failed attempts
const inFlight = new Set();
let sweeping = false;
let timer = null;
let timerAt = 0;
let periodic = null;
let lastBacklogNote = 0;

function schedule(ms) {
  const at = Date.now() + Math.max(0, ms);
  if (timer && timerAt <= at) return;
  if (timer) clearTimeout(timer);
  timerAt = at;
  timer = setTimeout(() => { timer = null; timerAt = 0; void sweep(); }, Math.max(0, ms));
  timer.unref?.();
}
/** Run the backlog sweep now (e.g. right after an admin adds an AI key or changes providers). */
export function wakeModeration() { schedule(0); }
function startSweeper() {
  if (periodic) return;
  periodic = setInterval(() => void sweep(), 60e3);
  periodic.unref?.();
  schedule(2000);
}

const setStatus = (id, status) => {
  db.prepare('UPDATE messages SET moderation_status = ? WHERE id = ?').run(status, id);
  emitMessageUpdated(id);
};

export async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    for (let rounds = 0; rounds < 50; rounds++) {
      if (!isModerationActive()) return;
      const size = Math.min(25, Math.max(1, Number(getSetting('moderation_batch_size')) || 10));
      const waitMs = Math.max(0, Number(getSetting('moderation_batch_wait_seconds')) || 0) * 1000;
      // Expire very old backlog entries so the queue can't grow forever.
      db.prepare("UPDATE messages SET moderation_status = 'skipped' WHERE moderation_status = 'pending' AND created_at < ?")
        .run(Date.now() - BACKLOG_MAX_AGE_MS);
      const rows = db.prepare(`SELECT id, user_id, conversation_id, body, created_at, COALESCE(edited_at, created_at) AS touched
        FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL ORDER BY id LIMIT ?`).all(size + inFlight.size)
        .filter((r) => !inFlight.has(r.id)).slice(0, size);
      if (!rows.length) return;
      // Wait (briefly) for a fuller batch: fewer requests = more messages per free daily quota.
      const oldest = Math.min(...rows.map((r) => r.touched));
      if (rows.length < size && Date.now() - oldest < waitMs) { schedule(oldest + waitMs - Date.now()); return; }

      const empty = rows.filter((r) => !r.body.trim());
      for (const r of empty) setStatus(r.id, 'skipped');
      const batch = rows.filter((r) => r.body.trim());
      if (!batch.length) continue;
      batch.forEach((r) => inFlight.add(r.id));
      let result;
      try {
        result = await classifyBatch(batch.map((r) => ({ id: r.id, text: r.body })));
      } catch (err) {
        batch.forEach((r) => inFlight.delete(r.id));
        if (err.status === 503) {
          // Every provider is rate-limited / out of quota / down: keep them pending and retry when one frees up.
          if (Date.now() - lastBacklogNote > 10 * 60e3) {
            lastBacklogNote = Date.now();
            console.warn(`[moderation] ${err.message}; ${countPending()} message(s) waiting. Next try ${new Date(err.until).toISOString()}`);
          }
          schedule(Math.min(Math.max(err.until - Date.now(), 5e3), 10 * 60e3));
          return;
        }
        for (const r of batch) bumpAttempt(r.id);
        continue;
      }
      batch.forEach((r) => inFlight.delete(r.id));
      for (const r of batch) {
        const verdict = result.verdicts.get(r.id);
        // Edited while we were classifying? Its new text is already 'pending' again; leave it for the next round.
        const current = db.prepare('SELECT body, moderation_status, deleted_at FROM messages WHERE id = ?').get(r.id);
        if (!current || current.deleted_at != null || current.body !== r.body) continue;
        if (!verdict) { bumpAttempt(r.id); continue; }
        attempts.delete(r.id);
        if (!verdict.violation || verdict.severity === 'low') { setStatus(r.id, 'clean'); continue; } // light stuff is fine
        flagMessage({
          messageId: r.id, userId: r.user_id, conversationId: r.conversation_id, body: r.body,
          categories: verdict.categories, severity: verdict.severity, reason: verdict.reason,
          source: 'ai', model: `${result.provider}:${result.model}`,
        });
      }
    }
  } catch (err) {
    console.warn(`[moderation] sweep failed: ${err?.message ?? err}`);
  } finally {
    sweeping = false;
  }
}

function bumpAttempt(id) {
  const n = (attempts.get(id) || 0) + 1;
  attempts.set(id, n);
  if (n >= MAX_ATTEMPTS) { attempts.delete(id); setStatus(id, 'error'); }
}
const countPending = () => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL").get().n;

/**
 * Queue a stored message for (batched) moderation. Never throws.
 * Statuses: skipped (disabled / no key / empty), pending (in backlog), clean, flagged (via flagMessage), error.
 */
export function moderateMessage(messageId) {
  try {
    const row = db.prepare('SELECT id, body, deleted_at FROM messages WHERE id = ?').get(messageId);
    if (!row) return Promise.resolve();
    if (!isModerationActive() || row.deleted_at != null || !row.body.trim() || isTrivial(row.body)) {
      db.prepare("UPDATE messages SET moderation_status = 'skipped' WHERE id = ?").run(messageId);
      return Promise.resolve();
    }
    db.prepare("UPDATE messages SET moderation_status = 'pending' WHERE id = ?").run(messageId);
    attempts.delete(messageId);
    const size = Number(getSetting('moderation_batch_size')) || 10;
    const waitMs = (Number(getSetting('moderation_batch_wait_seconds')) || 0) * 1000;
    schedule(countPending() >= size ? 0 : waitMs);
  } catch (err) {
    console.warn(`[moderation] could not queue message ${messageId}: ${err?.message ?? err}`);
  }
  return Promise.resolve();
}

/** The admin-managed blocklist entries (validated when saved). Shared with the chat routes and /admin/blocklist/test. */
export function blocklistEntries() {
  const list = getSetting('blocklist');
  return Array.isArray(list) ? list : [];
}

/** Admin: provider quotas/cooldowns and backlog size. */
export function moderationStatus() {
  return { ...providerStatus(), active: isModerationActive(), pending: countPending(), batchSize: Number(getSetting('moderation_batch_size')) || 10 };
}

/** Validates a provider's key and model with a sample classification. */
export async function testConnection(provider) {
  const started = Date.now();
  try {
    const v = await classifyText('hello, how are you?', { provider });
    return { ok: true, provider: v.provider, model: v.model, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, provider: provider ?? null, model: null, error: err instanceof ModerationError ? err.message : 'Unexpected error', latencyMs: Date.now() - started };
  }
}
