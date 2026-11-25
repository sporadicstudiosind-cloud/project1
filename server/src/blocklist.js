import { getSetting } from './settings.js';
import { flagMessage } from './moderation.js';
import { HttpError } from './middleware.js';
import { findSevere, SEVERE_BLOCKED_MESSAGE } from './severe-filter.js';

// Blocklist matcher shared by the chat routes and the admin "test" endpoint (BE-NODE-ADMIN imports matchBlocklist).
// Entry: {id, pattern, isRegex, action: 'flag'|'block', severity: 'low'|'medium'|'high'}.
// - Plain entries: case-insensitive, whole-word (letters, digits and _ are word characters); whitespace in a phrase
//   matches any run of whitespace.
// - Regex entries: compiled with the 'i' flag. Invalid, over-long (>200 chars) or empty-matching patterns never match.

export const BLOCKLIST_MAX_ENTRIES = 200;
export const BLOCKLIST_MAX_PATTERN = 200;
export const BLOCKED_MESSAGE = 'Your message contains a blocked word or phrase';

const WORD = '[\\p{L}\\p{N}_]';
const SEVERITIES = ['low', 'medium', 'high'];
const ACTIONS = ['flag', 'block'];
const SEVERITY_RANK = { low: 0, medium: 1, high: 2 };
const CACHE_MAX = 500;
const cache = new Map();

const escapeForRegex = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Builds the matcher for a pattern. Returns {re} or {error}. Never throws. */
function build(rawPattern, isRegex) {
  const pattern = String(rawPattern ?? '').trim();
  if (!pattern) return { error: 'pattern is required' };
  if (pattern.length > BLOCKLIST_MAX_PATTERN) return { error: `pattern must be at most ${BLOCKLIST_MAX_PATTERN} characters` };
  try {
    const re = isRegex
      ? new RegExp(pattern, 'i')
      : new RegExp(`(?<!${WORD})${pattern.split(/\s+/).map(escapeForRegex).join('\\s+')}(?!${WORD})`, 'iu');
    if (re.test('')) return { error: 'pattern would match every message' };
    return { re };
  } catch (err) {
    return { error: `invalid regular expression: ${err.message}` };
  }
}

function compiled(pattern, isRegex) {
  const key = (isRegex ? 'r:' : 'w:') + pattern;
  if (!cache.has(key)) {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, build(pattern, isRegex).re ?? null);
  }
  return cache.get(key);
}

/** Returns null when the entry is valid, otherwise a human-readable reason (for admin validation). */
export function blocklistEntryError(entry) {
  if (!entry || typeof entry !== 'object') return 'entry must be an object';
  if (!ACTIONS.includes(entry.action)) return "action must be 'flag' or 'block'";
  if (!SEVERITIES.includes(entry.severity)) return "severity must be 'low', 'medium' or 'high'";
  const built = build(entry.pattern, entry.isRegex === true);
  return built.error ?? null;
}

/**
 * Returns [{id, pattern, action, severity}] for every valid entry that matches `text`.
 * Never throws: malformed entries are skipped. Only the first BLOCKLIST_MAX_ENTRIES entries are considered.
 */
export function matchBlocklist(text, entries) {
  if (typeof text !== 'string' || !text || !Array.isArray(entries)) return [];
  const subject = text.normalize('NFKC');
  const out = [];
  for (const e of entries.slice(0, BLOCKLIST_MAX_ENTRIES)) {
    if (!e || typeof e !== 'object' || !ACTIONS.includes(e.action) || typeof e.pattern !== 'string') continue;
    const re = compiled(e.pattern.trim(), e.isRegex === true);
    if (re && re.test(subject)) {
      out.push({
        id: e.id ?? null,
        pattern: e.pattern,
        action: e.action,
        severity: SEVERITIES.includes(e.severity) ? e.severity : 'medium',
      });
    }
  }
  return out;
}

/**
 * Checks outgoing text against the stored blocklist. Throws 400 when a 'block' entry matches; otherwise returns
 * the 'flag' hits (the caller stores the message, then calls recordBlocklistFlag).
 */
export function screenForBlocklist(text) {
  // Built-in severe-term filter first (free, no AI): block-tier slurs are refused, flag-tier terms are flagged.
  const severe = getSetting('severe_filter') !== false ? findSevere(text) : null;
  if (severe?.tier === 'block') throw new HttpError(400, SEVERE_BLOCKED_MESSAGE);
  const hits = matchBlocklist(text, getSetting('blocklist') ?? []);
  if (severe) hits.push({ id: 'builtin', pattern: 'built-in filter', action: 'flag', severity: 'high' });
  if (hits.some((h) => h.action === 'block')) throw new HttpError(400, BLOCKED_MESSAGE);
  return hits.filter((h) => h.action === 'flag');
}

/**
 * Records one moderation flag (source 'admin', model 'blocklist') for the most severe 'flag' hit.
 * Silent: the caller emits message:new / message:updated itself. No-op when there are no hits.
 */
export function recordBlocklistFlag({ flagHits, messageId, userId, conversationId, body }) {
  if (!flagHits?.length) return null;
  const top = flagHits.reduce((a, b) => (SEVERITY_RANK[b.severity] > SEVERITY_RANK[a.severity] ? b : a));
  return flagMessage({
    messageId, userId, conversationId, body, categories: ['blocklist'], severity: top.severity,
    reason: `Blocklist: ${top.pattern}`, source: 'admin', model: 'blocklist', silent: true,
  });
}
