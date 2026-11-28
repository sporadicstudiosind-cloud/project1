// Port of server/src/algo/simhash.js (keep the two identical; the Node suite tests the algorithm).
// 64-bit SimHash for near-duplicate detection (Charikar).
// Features: lowercased word 3-shingles; text with fewer than 3 words falls back to character 4-grams.
// The 64 bits are two independent 32-bit FNV-1a hashes (different offset bases, then a murmur3 finaliser), so no BigInt
// is needed and the result is stored/compared as 16 hex characters (JS numbers and D1 integers are only 53-bit safe).

const FNV_PRIME = 0x01000193;

function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
function fnv1a32(str: string, basis: number): number {
  let h = basis >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return fmix32(h);
}

/** The features SimHash is built from (exported for tests). */
export function simhashFeatures(text: string): string[] {
  const norm = String(text ?? '').toLowerCase().normalize('NFKC');
  const words = norm.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length >= 3) {
    const out: string[] = [];
    for (let i = 0; i + 3 <= words.length; i++) out.push(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
    return out;
  }
  // Short text: character 4-grams over the whitespace-collapsed string (keeps emoji and punctuation).
  const chars = Array.from(norm.replace(/\s+/g, ' ').trim());
  if (chars.length === 0) return [];
  if (chars.length < 4) return [chars.join('')];
  const out: string[] = [];
  for (let i = 0; i + 4 <= chars.length; i++) out.push(chars.slice(i, i + 4).join(''));
  return out;
}

/** 64-bit SimHash of `text` as 16 lowercase hex characters (high word first). */
export function simhash(text: string): string {
  const v = new Int32Array(64);
  for (const f of simhashFeatures(text)) {
    const hi = fnv1a32(f, 0x811c9dc5);
    const lo = fnv1a32(f, 0x050c5d1f);
    for (let b = 0; b < 32; b++) {
      v[b] += (hi >>> b) & 1 ? 1 : -1;
      v[32 + b] += (lo >>> b) & 1 ? 1 : -1;
    }
  }
  let hi = 0;
  let lo = 0;
  for (let b = 0; b < 32; b++) {
    if (v[b] > 0) hi |= 1 << b;
    if (v[32 + b] > 0) lo |= 1 << b;
  }
  return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0');
}

function popcount32(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}

/** Number of differing bits between two 16-hex-char SimHashes (0..64). */
export function hammingDistance(a: string, b: string): number {
  const ah = parseInt(a.slice(0, 8), 16);
  const al = parseInt(a.slice(8, 16), 16);
  const bh = parseInt(b.slice(0, 8), 16);
  const bl = parseInt(b.slice(8, 16), 16);
  return popcount32((ah ^ bh) >>> 0) + popcount32((al ^ bl) >>> 0);
}

// ---- near-duplicate policy (shared by the Node in-memory guard and the Worker's ChatHub) ----
export const DUPE_MIN_LENGTH = 20;          // shorter messages ("lol", "same 😭", "ok") are never refused
export const DUPE_MAX_DISTANCE = 3;         // Hamming distance <= 3 counts as "the same message"
export const DUPE_HISTORY = 5;              // compare with the sender's last 5 messages...
export const DUPE_WINDOW_MS = 2 * 60 * 1000; // ...from the past 2 minutes
export const DUPE_MESSAGE = "Looks like you're repeating yourself, try saying something new.";

/** Whether `text` is long enough to be checked at all. */
export const dupeEligible = (text: string | null | undefined) => String(text ?? '').trim().length >= DUPE_MIN_LENGTH;

/**
 * Checks `hash` against a sender's recent [{h, t}] (newest last). Returns {dupe, recent} where `recent` is the pruned list
 * (window + history cap) with this hash appended when it is not a duplicate. Pure: callers keep the list.
 */
export type RecentHash = { h: string; t: number };
export function checkNearDuplicate(recent: RecentHash[] | undefined, hash: string, now: number): { dupe: boolean; recent: RecentHash[] } {
  const live = (recent ?? []).filter((r) => now - r.t < DUPE_WINDOW_MS).slice(-DUPE_HISTORY);
  const dupe = live.some((r) => hammingDistance(r.h, hash) <= DUPE_MAX_DISTANCE);
  if (dupe) return { dupe: true, recent: live };
  return { dupe: false, recent: [...live, { h: hash, t: now }].slice(-DUPE_HISTORY) };
}
