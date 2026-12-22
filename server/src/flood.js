// Flood protection for the Node server (in memory; one process). The Worker keeps the same state in its ChatHub Durable
// Object (worker/src/hub.ts `guard`). Two independent checks, both skipped for staff (mod and above):
//  - token buckets per user: messages (burst 8, 1 per 1.5 s) and reactions/votes (burst 20, 4 per s). Separate from and
//    in addition to slow mode; the bypass_slow_mode perk does NOT exempt anyone (this is flood protection).
//  - near-duplicate messages: SimHash of the text vs the sender's last 5 messages in the past 2 minutes (setting
//    spam_dupe_filter, default on). Only texts of 20+ characters are checked.
import { FAST_BUCKET, MESSAGE_BUCKET, REACTION_BUCKET, RATE_MESSAGE, RATE_REACTION, takeToken, bucketIdle } from './algo/token-bucket.js';
import { simhash, checkNearDuplicate, dupeEligible, DUPE_MESSAGE, DUPE_WINDOW_MS } from './algo/simhash.js';

const BUCKETS = { msg: MESSAGE_BUCKET, fast: FAST_BUCKET, rx: REACTION_BUCKET };
/** userId -> { msg?: {tokens, at}, rx?: {tokens, at}, recent?: [{h, t}] } */
const state = new Map();
let sweptAt = 0;

/** Drops users whose buckets are full again and whose duplicate window is empty (keeps the map small). */
function sweep(now) {
  if (now - sweptAt < 60_000) return;
  sweptAt = now;
  for (const [uid, s] of state) {
    const fresh = (s.recent ?? []).some((r) => now - r.t < DUPE_WINDOW_MS);
    if (!fresh && bucketIdle(s.msg, now, MESSAGE_BUCKET) && bucketIdle(s.fast, now, FAST_BUCKET) && bucketIdle(s.rx, now, REACTION_BUCKET)) state.delete(uid);
  }
}
const slot = (userId) => {
  let s = state.get(userId);
  if (!s) state.set(userId, (s = {}));
  return s;
};

/**
 * Takes one token from the user's `kind` bucket ('msg' | 'fast' | 'rx'). Returns null when allowed, else
 * {error, retryAfter (whole seconds, >= 1), reason: 'rate_limited'}.
 */
export function takeFloodToken(userId, kind, now = Date.now()) {
  sweep(now);
  const s = slot(userId);
  const r = takeToken(s[kind], now, BUCKETS[kind]);
  s[kind] = r.state;
  if (r.ok) return null;
  return { error: kind === 'rx' ? RATE_REACTION : RATE_MESSAGE, retryAfter: Math.max(1, Math.ceil(r.retryAfterMs / 1000)), reason: 'rate_limited' };
}

/**
 * Near-duplicate check for a message about to be sent. Records the hash when it passes. Returns null when allowed,
 * else {error, reason: 'duplicate'}.
 */
export function checkDuplicate(userId, text, now = Date.now()) {
  if (!dupeEligible(text)) return null;
  const s = slot(userId);
  const r = checkNearDuplicate(s.recent, simhash(text), now);
  s.recent = r.recent;
  return r.dupe ? { error: DUPE_MESSAGE, reason: 'duplicate' } : null;
}

/** Tests: forget everything. */
export function resetFlood() {
  state.clear();
  sweptAt = 0;
}
