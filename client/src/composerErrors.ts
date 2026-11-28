import { ApiError } from './api'

/**
 * Refusals that mean "this message cannot be sent as written" (blocklist, slow mode, suspension, size).
 * The composer restores the draft for these instead of keeping a failed message in the thread.
 */
export function isPolicyRejection(err: unknown): err is ApiError {
  return err instanceof ApiError && [400, 403, 413, 429].includes(err.status)
}

/**
 * ---- algo ---- Why a 429 refused the send: 'rate_limited' (token-bucket flood limit), 'duplicate' (near-duplicate filter),
 * or null (slow mode, or not a 429).
 */
export function refusalReason(err: unknown): 'rate_limited' | 'duplicate' | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null
  const reason = err.data && typeof err.data === 'object' ? (err.data as Record<string, unknown>).reason : null
  return reason === 'rate_limited' || reason === 'duplicate' ? reason : null
}

/** Seconds until the next message is allowed, from a 429 body's `retryAfter`. Null for other errors (and duplicates). */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null
  if (refusalReason(err) === 'duplicate') return null
  const data = err.data && typeof err.data === 'object' ? (err.data as Record<string, unknown>) : {}
  const n = Number(data.retryAfter)
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 10
}

const GENERIC_STATUS_TEXT = /^Request failed \(\d+\)$/

/** Plain-language text for a failed send or upload. Never shows raw JSON or bare status codes. */
export function describeSendError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Your session has expired. Sign in again to send messages.'
    if (err.status === 413) return GENERIC_STATUS_TEXT.test(err.message) ? 'That file is too large to send.' : err.message
    if (err.status === 429 && refusalReason(err) === 'duplicate') return err.message
    if (err.status === 429 && refusalReason(err) === 'rate_limited') return "You're sending messages too fast. Wait a moment before sending again."
    if (err.status === 429) return 'Slow mode is on. Wait a moment before sending again.'
    if (err.status >= 500) return 'The server had a problem. Your message was not sent.'
    if (!GENERIC_STATUS_TEXT.test(err.message)) return err.message
    return 'Could not send your message.'
  }
  // fetch() rejects with a TypeError when the request never reaches the server.
  if (err instanceof TypeError) return 'Could not send. Check your connection.'
  return 'Could not send your message.'
}
