import type { Env } from './env';
import { first } from './db';
import { HttpError } from './http';
import { flagMessage } from './moderation';
import { findSevere, SEVERE_BLOCKED_MESSAGE } from './severe-filter';

// Admin-managed blocklist (settings key `blocklist`). Same semantics as server/src/blocklist.js:
//   - plain entries: case-insensitive whole-word / whole-phrase match (unicode-aware word boundaries);
//   - regex entries: case-insensitive RegExp, validated and length-limited; invalid or unsafe patterns never match.
// Only the first MAX_TEXT characters of a body are scanned (message bodies are capped at 4000, or 8000 with the
// longer_messages custom-role perk).

export type BlocklistAction = 'flag' | 'block';
export type BlocklistSeverity = 'low' | 'medium' | 'high';
export type BlocklistEntry = {
  id: number | string; pattern: string; isRegex: boolean; action: BlocklistAction; severity: BlocklistSeverity;
};
export type BlocklistMatch = { id: number | string; pattern: string; action: BlocklistAction; severity: BlocklistSeverity };

export const MAX_PATTERN_LENGTH = 200;
const MAX_TEXT = 8000;
const WORD_CHAR = '\\p{L}\\p{N}_';

/**
 * Best-effort guard against catastrophic backtracking (no regex timeout exists in Workers): rejects a quantified
 * group that is itself quantified, e.g. `(a+)+`, `(\w*)*`, `(.+){2,}`. Admin validation should use the same check.
 */
export function isSafeRegex(pattern: string): boolean {
  if (typeof pattern !== 'string' || !pattern.length || pattern.length > MAX_PATTERN_LENGTH) return false;
  if (/\((?:\?:)?[^()]*[*+}]\)[*+{]/.test(pattern)) return false;
  try { new RegExp(pattern, 'i'); return true; } catch { return false; }
}

const cache = new Map<string, RegExp | null>();
// Only SyntaxCharacters are escaped: under the `u` flag any other escape (e.g. `\-`) is a SyntaxError.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(e: BlocklistEntry): RegExp | null {
  const pattern = String(e.pattern ?? '').trim();
  if (!pattern || pattern.length > MAX_PATTERN_LENGTH) return null;
  const key = `${e.isRegex ? 'r' : 'p'}:${pattern}`;
  if (cache.has(key)) return cache.get(key)!;
  let re: RegExp | null = null;
  try {
    if (e.isRegex) {
      if (isSafeRegex(pattern)) re = new RegExp(pattern, 'i');
    } else {
      const body = escapeRe(pattern).split(/\s+/).join('\\s+');
      re = new RegExp(`(?<![${WORD_CHAR}])${body}(?![${WORD_CHAR}])`, 'iu');
    }
  } catch {
    re = null;
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, re);
  return re;
}

/** Returns every entry that matches `text`, in entry order. Never throws; malformed entries are skipped. */
export function matchBlocklist(text: unknown, entries: unknown): BlocklistMatch[] {
  if (typeof text !== 'string' || !text || !Array.isArray(entries)) return [];
  const sample = text.slice(0, MAX_TEXT);
  const out: BlocklistMatch[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object' || typeof (raw as any).pattern !== 'string') continue;
    const e = raw as BlocklistEntry;
    const re = compile({ ...e, action: e.action === 'block' ? 'block' : 'flag', severity: e.severity ?? 'medium' });
    if (re && re.test(sample)) {
      out.push({
        id: e.id, pattern: e.pattern,
        action: e.action === 'block' ? 'block' : 'flag',
        severity: e.severity === 'low' || e.severity === 'high' ? e.severity : 'medium',
      });
    }
  }
  return out;
}

/**
 * Reads the blocklist straight from the settings table (one query). Read directly rather than through getAllSettings,
 * which only returns keys listed in SETTING_DEFAULTS. Malformed JSON yields an empty list (fail-open).
 */
export async function loadBlocklist(env: Env): Promise<BlocklistEntry[]> {
  try {
    const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = 'blocklist'");
    const list = row ? JSON.parse(row.value) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// ---- write-path helpers (messages, polls) ----
export const BLOCKED_MESSAGE = 'Your message contains a blocked word or phrase';
/** Throws 400 on a 'block' match. Returns the 'flag' matches, which are recorded after the write. */
export async function screenBlocklist(env: Env, text: string): Promise<BlocklistMatch[]> {
  if (!text) return [];
  // Built-in severe-term filter first (free, no AI): block-tier slurs are refused, flag-tier terms are flagged.
  const off = (await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = 'severe_filter'"))?.value === 'false';
  const severe = off ? null : findSevere(text);
  if (severe?.tier === 'block') throw new HttpError(400, SEVERE_BLOCKED_MESSAGE);
  const hits = matchBlocklist(text, await loadBlocklist(env));
  if (severe) hits.push({ id: 'builtin', pattern: 'built-in filter', action: 'flag', severity: 'high' });
  if (hits.some((h) => h.action === 'block')) throw new HttpError(400, BLOCKED_MESSAGE);
  return hits.filter((h) => h.action === 'flag');
}
/** One admin-source flag per message for its 'flag' blocklist matches (hides it when the severity warrants). */
export async function recordBlocklistFlags(env: Env, hits: BlocklistMatch[], messageId: number, userId: number, convId: number, text: string) {
  if (!hits.length) return;
  const rank = { low: 0, medium: 1, high: 2 } as const;
  const severity = hits.reduce((a, h) => (rank[h.severity] > rank[a] ? h.severity : a), 'low' as 'low' | 'medium' | 'high');
  await flagMessage(env, {
    messageId, userId, conversationId: convId, body: text, categories: ['blocklist'], severity,
    reason: `Blocklist: ${hits.map((h) => h.pattern).join(', ')}`, source: 'admin', model: 'blocklist',
  });
}

