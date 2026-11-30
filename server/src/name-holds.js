import crypto from 'node:crypto';
import { db, tx, now } from './db.js';
import { getSetting, audit } from './settings.js';
import { matchBlocklist } from './blocklist.js';
import { findSevere } from './severe-filter.js';
import { classifyBatch, anyProviderConfigured } from './ai-providers.js';
import { toMe, toPublicUser, broadcastUserUpdated } from './serialize.js';
import { emitToUser } from './socket.js';
import { recomputeStrikes, serializeFlag } from './moderation.js';
import { HttpError, NAME_HELD_MESSAGE } from './middleware.js';

// Name checks, name holds and name locks. Mirrored in worker/src/name-holds.ts (keep the two identical).
//
// Account names (username + display name) go through the same word filter as messages (built-in severe filter + the
// admin blocklist) and, when AI moderation is on, the AI classifier. Only medium/high severity counts: low-severity
// verdicts are allowed (AI false positives). Never log, audit or echo the matched word.
// - Register and self-service renames that fail are rejected (nothing is lost).
// - The owner's "Scan existing names" puts accounts that fail on a NAME HOLD: hidden from everyone else ("Hidden
//   user"), limited to renaming themselves, with a flag in the moderation queue (model 'name-check', no strike).
//   A passing rename lifts the hold; staff with review_flags can approve the name or force-reset it.
// - A NAME LOCK (staff, lock_names) stops the user changing their own name at all; staff can still rename them.

export const NAME_REJECTED_MESSAGE = 'Pick a different name: that one is not allowed here.';
export { NAME_HELD_MESSAGE };
export const NAME_LOCKED_MESSAGE = 'Your name has been locked by staff.';
export const NAME_FLAG_MODEL = 'name-check';
export const SCAN_BATCH = 25;

const RANK = { low: 0, medium: 1, high: 2 };

/** Text the filters see: both names, with the handle also split on underscores so filter words inside it match. */
export const nameText = (username, displayName) =>
  [displayName ?? '', username ?? '', String(username ?? '').replace(/_+/g, ' ')].filter(Boolean).join('\n');
const aiText = (username, displayName) =>
  `This is a person's chat profile name, not a message. Display name: ${displayName ?? ''}\nUsername: ${username ?? ''}`;

/** Word filter only (free, synchronous). {severity, reason, source:'filter'} or null. */
export function filterName(username, displayName) {
  const text = nameText(username, displayName);
  if (getSetting('severe_filter') !== false && findSevere(text)) return { severity: 'high', reason: 'Built-in word filter', source: 'filter' };
  const list = getSetting('blocklist');
  const hits = matchBlocklist(text, Array.isArray(list) ? list : [])
    .filter((h) => h.action === 'block' || h.severity !== 'low');
  if (!hits.length) return null;
  const top = hits.reduce((a, b) => (RANK[b.severity] > RANK[a.severity] ? b : a));
  return { severity: top.action === 'block' && top.severity === 'low' ? 'medium' : top.severity, reason: 'Blocklist', source: 'filter' };
}

const aiActive = () => !!getSetting('moderation_enabled') && getSetting('name_ai_check') !== false && anyProviderConfigured();

/**
 * Checks many accounts at once: items [{id, username, displayName}] -> {failures: Map<id, verdict>, aiChecked}.
 * The filter runs first; the rest go to the AI in ONE batch request. AI trouble fails open (the name passes).
 */
export async function checkNames(items) {
  const failures = new Map();
  const rest = [];
  for (const it of items) {
    const f = filterName(it.username, it.displayName);
    if (f) failures.set(it.id, f); else rest.push(it);
  }
  let aiChecked = false;
  if (rest.length && aiActive()) {
    try {
      const { verdicts, provider, model } = await classifyBatch(rest.map((it) => ({ id: it.id, text: aiText(it.username, it.displayName) })));
      aiChecked = true;
      for (const it of rest) {
        const v = verdicts.get(it.id);
        if (v?.violation && (v.severity === 'medium' || v.severity === 'high')) {
          failures.set(it.id, { severity: v.severity, reason: String(v.reason || 'AI name check').slice(0, 200), source: 'ai', categories: v.categories, model: `${provider}:${model}` });
        }
      }
    } catch (err) {
      console.warn(`[names] AI name check unavailable, names allowed: ${err?.message ?? 'unknown error'}`);
    }
  }
  return { failures, aiChecked };
}

/** One account's names. The failure verdict or null. */
export async function checkName(username, displayName) {
  return (await checkNames([{ id: 1, username, displayName }])).failures.get(1) ?? null;
}

/** Throws 400 "Pick a different name" when the names fail (register / rename). */
export async function assertNameAllowed(username, displayName) {
  if (await checkName(username, displayName)) throw new HttpError(400, NAME_REJECTED_MESSAGE, { code: 'name_rejected' });
}

export const isNameFlag = (row) => typeof row?.model === 'string' && row.model.startsWith(NAME_FLAG_MODEL);

function pushUser(io, userId) {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row) return;
  emitToUser(io, userId, 'account:updated', toMe(row));
  broadcastUserUpdated(io, userId);
}

/** Puts an account on a name hold and opens a moderation flag for it. No-op when already held. Returns the flag. */
export function holdName(io, userId, verdict) {
  const flagId = tx(() => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!u || u.name_held_at != null) return null;
    const t = now();
    db.prepare('UPDATE users SET name_held_at = ?, name_held_reason = ? WHERE id = ?').run(t, verdict.reason ?? 'Name check', userId);
    const info = db.prepare(`INSERT INTO moderation_flags
      (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, model, status, created_at)
      VALUES (NULL, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, 'open', ?)`).run(
      userId, `${u.display_name} (@${u.username})`, JSON.stringify(['name', ...(verdict.categories ?? [])]),
      verdict.severity === 'high' ? 'high' : 'medium', `Name check: ${verdict.reason ?? ''}`.slice(0, 500),
      verdict.source === 'ai' ? 'ai' : 'admin', verdict.model ? `${NAME_FLAG_MODEL}:${verdict.model}` : NAME_FLAG_MODEL, t,
    );
    audit(null, 'user.name_hold', 'user', userId, { source: verdict.source, severity: verdict.severity });
    return Number(info.lastInsertRowid);
  });
  if (flagId == null) return null;
  pushUser(io, userId);
  const flag = serializeFlag(flagId);
  io?.to('staff').emit('moderation:flag', flag);
  return flag;
}

/**
 * Lifts a name hold. how: 'renamed' (the user's new name passed: open name flags are upheld), 'approved' (staff:
 * dismissed) or 'reset' (staff reset the name: upheld). Name flags never count as strikes.
 */
export function liftNameHold(io, userId, how, adminId = null) {
  const status = how === 'approved' ? 'dismissed' : 'upheld';
  const changed = tx(() => {
    const r = db.prepare('UPDATE users SET name_held_at = NULL, name_held_reason = NULL WHERE id = ? AND name_held_at IS NOT NULL').run(userId);
    db.prepare(`UPDATE moderation_flags SET status = ?, reviewed_by = ?, reviewed_at = ?
      WHERE user_id = ? AND status = 'open' AND model LIKE '${NAME_FLAG_MODEL}%'`).run(status, adminId, now(), userId);
    recomputeStrikes(userId);
    if (r.changes) audit(adminId, `user.name_hold_${how}`, 'user', userId, {});
    return r.changes > 0;
  });
  pushUser(io, userId);
  return changed;
}

/** DB only (inside the flag-review transaction): dismissing a name flag approves the name. The caller emits. */
export function clearNameHoldFor(userId, adminId = null) {
  const r = db.prepare('UPDATE users SET name_held_at = NULL, name_held_reason = NULL WHERE id = ? AND name_held_at IS NOT NULL').run(userId);
  if (r.changes) audit(adminId, 'user.name_hold_approved', 'user', userId, { via: 'flag' });
}

/** A free neutral handle: user<id>, then user<id>_<hex> on a clash. */
function neutralUsername(userId) {
  let name = `user${userId}`;
  while (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id != ?').get(name, userId)) {
    name = `user${userId}_${crypto.randomBytes(2).toString('hex')}`;
  }
  return name.slice(0, 24);
}

/** Staff force-reset: neutral handle + display name, hold lifted. */
export function resetName(io, userId, adminId) {
  const username = neutralUsername(userId);
  db.prepare('UPDATE users SET username = ?, display_name = ? WHERE id = ?').run(username, `User ${userId}`, userId);
  audit(adminId, 'user.name_reset', 'user', userId, {});
  liftNameHold(io, userId, 'reset', adminId);
}

/** Staff name lock on/off. */
export function setNameLock(io, userId, locked, adminId) {
  db.prepare('UPDATE users SET name_locked = ? WHERE id = ?').run(locked ? 1 : 0, userId);
  audit(adminId, locked ? 'user.name_locked' : 'user.name_unlocked', 'user', userId, {});
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (row) emitToUser(io, userId, 'account:updated', toMe(row));
}

/**
 * Owner scan: the next SCAN_BATCH accounts after `cursor` (by id), skipping the owner and accounts already held.
 * One AI batch request per call; the client loops with nextCursor until it is null.
 */
export async function scanNames(io, cursor = 0) {
  const rows = db.prepare(`SELECT id, username, display_name, role, name_held_at FROM users WHERE id > ? ORDER BY id LIMIT ?`)
    .all(cursor, SCAN_BATCH);
  const items = rows.filter((r) => r.role !== 'owner' && r.name_held_at == null)
    .map((r) => ({ id: r.id, username: r.username, displayName: r.display_name }));
  const { failures, aiChecked } = await checkNames(items);
  let held = 0;
  for (const [id, verdict] of failures) if (holdName(io, id, verdict)) held++;
  const remaining = rows.length ? db.prepare('SELECT COUNT(*) AS n FROM users WHERE id > ?').get(rows[rows.length - 1].id).n : 0;
  return {
    checked: items.length, held, aiChecked: items.length ? aiChecked : true,
    nextCursor: rows.length === SCAN_BATCH && remaining > 0 ? rows[rows.length - 1].id : null, remaining,
  };
}

/** Staff view of a held account (real name included: staff only). */
export function heldUserView(u) {
  return {
    ...toPublicUser(u, { reveal: true }),
    nameHeldAt: u.name_held_at ?? null, nameHeldReason: u.name_held_reason ?? null, nameLocked: !!u.name_locked,
  };
}
