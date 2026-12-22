// Port of server/src/algo/token-bucket.js (keep the two identical; the Node suite tests it with fake time).
// Token bucket (pure; state is {tokens, at}).
export type BucketState = { tokens: number; at: number };
export type BucketConfig = { readonly capacity: number; readonly refillPerSec: number };
// Allows short bursts up to `capacity`, then a sustained rate of `refillPerSec`.

/** Per-user message sends: burst of 8, then one every 1.5 s. */
export const MESSAGE_BUCKET = Object.freeze({ capacity: 8, refillPerSec: 1 / 1.5 });
/** Per-user reactions and suggestion votes: looser, burst of 20, then 4 per second. */
export const REACTION_BUCKET = Object.freeze({ capacity: 20, refillPerSec: 4 });
/** Messages in DMs and groups while the owner has the speed limit off (setting chat_send_limit): only stops scripts. */
export const FAST_BUCKET = Object.freeze({ capacity: 25, refillPerSec: 4 });
export const RATE_MESSAGE = "You're sending messages too fast";
export const RATE_REACTION = "You're reacting too fast";

/**
 * Tries to take `cost` tokens at time `now` (ms). Returns {ok, state, retryAfterMs}. A missing state is a full bucket.
 * On refusal the state is still advanced (refilled), so nothing is lost.
 */
export function takeToken(state: BucketState | undefined, now: number, cfg: BucketConfig, cost = 1): { ok: boolean; state: BucketState; retryAfterMs: number } {
  const prev = state ?? { tokens: cfg.capacity, at: now };
  const elapsed = Math.max(0, now - prev.at) / 1000;
  const tokens = Math.min(cfg.capacity, prev.tokens + elapsed * cfg.refillPerSec);
  if (tokens >= cost) return { ok: true, state: { tokens: tokens - cost, at: now }, retryAfterMs: 0 };
  const retryAfterMs = Math.ceil(((cost - tokens) / cfg.refillPerSec) * 1000);
  return { ok: false, state: { tokens, at: now }, retryAfterMs };
}

/** True when a bucket would be full again by `now` (safe to forget). */
export const bucketIdle = (state: BucketState | undefined, now: number, cfg: BucketConfig) => !state || state.tokens + ((now - state.at) / 1000) * cfg.refillPerSec >= cfg.capacity;
