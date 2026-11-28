// ---- algo ---- Pure algorithm tests: Wilson score, SimHash, token bucket and the client's Myers word diff.
import { describe, it, expect } from 'vitest';
import { wilsonLowerBound, compareByWilson } from '../src/algo/wilson.js';
import { simhash, hammingDistance, simhashFeatures, checkNearDuplicate, DUPE_WINDOW_MS } from '../src/algo/simhash.js';
import { takeToken, MESSAGE_BUCKET, REACTION_BUCKET } from '../src/algo/token-bucket.js';
import { diffWords, myersDiff, diffStats } from '../../client/src/lib/diff.ts';

describe('wilsonLowerBound', () => {
  it('is 0 with no votes and stays in [0, 1]', () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(0, 10)).toBe(0);
    const all = wilsonLowerBound(1000, 0);
    expect(all).toBeGreaterThan(0.99);
    expect(all).toBeLessThanOrEqual(1);
  });
  it('matches the textbook value (z = 1.96)', () => {
    // 1 up / 0 down: 1 / (1 + z^2) = 0.2065...
    expect(wilsonLowerBound(1, 0)).toBeCloseTo(1 / (1 + 1.96 * 1.96), 10);
    // 5 up / 5 down at 95%: 0.2366...
    expect(wilsonLowerBound(5, 5)).toBeCloseTo(0.236593, 5);
  });
  it('prefers many positive votes over a few perfect ones', () => {
    expect(wilsonLowerBound(40, 5)).toBeGreaterThan(wilsonLowerBound(2, 0));
    expect(wilsonLowerBound(10, 1)).toBeGreaterThan(wilsonLowerBound(10, 5));
  });
  it('orders tallies: score, then net votes, then newest', () => {
    const list = [
      { id: 1, up: 0, down: 0 },
      { id: 2, up: 2, down: 0 },
      { id: 3, up: 40, down: 5 },
      { id: 4, up: 0, down: 0 },
      { id: 5, up: 0, down: 3 },
    ];
    expect([...list].sort(compareByWilson).map((x) => x.id)).toEqual([3, 2, 4, 1, 5]);
  });
});

describe('simhash', () => {
  const spam = 'Buy cheap followers now at my website, best deal ever';
  it('is 64 bits of hex and deterministic', () => {
    expect(simhash(spam)).toMatch(/^[0-9a-f]{16}$/);
    expect(simhash(spam)).toBe(simhash(spam));
  });
  it('uses word 3-shingles, falling back to character 4-grams', () => {
    expect(simhashFeatures('One two three four')).toEqual(['one two three', 'two three four']);
    expect(simhashFeatures('same 😭')).toEqual(['same', 'ame ', 'me 😭']);
    expect(simhashFeatures('ok')).toEqual(['ok']);
  });
  it('treats case, punctuation and spacing variants as near-duplicates', () => {
    expect(hammingDistance(simhash(spam), simhash('BUY cheap followers now at my website!!! best   deal ever'))).toBeLessThanOrEqual(3);
  });
  it('keeps different messages far apart', () => {
    expect(hammingDistance(simhash(spam), simhash('What time is the meeting tomorrow? I forgot to check'))).toBeGreaterThan(3);
  });
  it('hamming distance counts differing bits', () => {
    expect(hammingDistance('0000000000000000', '0000000000000000')).toBe(0);
    expect(hammingDistance('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingDistance('8000000000000001', '0000000000000000')).toBe(2);
  });
  it('checkNearDuplicate keeps a 5-message, 2-minute window', () => {
    const h = simhash(spam);
    let r = checkNearDuplicate([], h, 1000);
    expect(r.dupe).toBe(false);
    expect(checkNearDuplicate(r.recent, h, 2000).dupe).toBe(true);
    expect(checkNearDuplicate(r.recent, h, 1000 + DUPE_WINDOW_MS).dupe).toBe(false); // window expired
    // five other messages push it out of the history
    for (let i = 0; i < 5; i++) r = checkNearDuplicate(r.recent, simhash(`unrelated message number ${i} about topic ${i * 7}`), 3000 + i);
    expect(checkNearDuplicate(r.recent, h, 4000).dupe).toBe(false);
  });
});

describe('token bucket (fake time)', () => {
  it('allows a burst of 8 messages, then one per 1.5 s', () => {
    let s;
    let t = 0;
    for (let i = 0; i < 8; i++) {
      const r = takeToken(s, t, MESSAGE_BUCKET);
      expect(r.ok).toBe(true);
      s = r.state;
    }
    const refused = takeToken(s, t, MESSAGE_BUCKET);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterMs).toBe(1500);
    t += 1499;
    expect(takeToken(refused.state, t, MESSAGE_BUCKET).ok).toBe(false);
    t += 1;
    const ok = takeToken(refused.state, t, MESSAGE_BUCKET);
    expect(ok.ok).toBe(true);
    // a sustained flood (one every 0.5 s) gets ~1 in 3 through
    s = ok.state;
    let passed = 0;
    for (let i = 0; i < 30; i++) {
      t += 500;
      const r = takeToken(s, t, MESSAGE_BUCKET);
      s = r.state;
      if (r.ok) passed++;
    }
    expect(passed).toBe(10);
  });
  it('refills to capacity, never beyond', () => {
    const r = takeToken({ tokens: 0, at: 0 }, 60_000, MESSAGE_BUCKET);
    expect(r.ok).toBe(true);
    expect(r.state.tokens).toBe(MESSAGE_BUCKET.capacity - 1);
  });
  it('the reaction bucket is looser: 20 burst, 4 per second', () => {
    let s;
    for (let i = 0; i < 20; i++) s = takeToken(s, 0, REACTION_BUCKET).state;
    const r = takeToken(s, 0, REACTION_BUCKET);
    expect(r.ok).toBe(false);
    expect(r.retryAfterMs).toBe(250);
    expect(takeToken(r.state, 250, REACTION_BUCKET).ok).toBe(true);
  });
});

describe('myers word diff (client/src/lib/diff.ts)', () => {
  const apply = (ops, side) => ops.filter((o) => o.type === 'equal' || o.type === side).map((o) => o.text).join('');
  it('reconstructs both sides', () => {
    const cases = [
      ['the quick brown fox', 'the slow brown dog'],
      ['', 'hello world'],
      ['hello world', ''],
      ['a b c d e f', 'a c e f g'],
      ['same text', 'same text'],
      ['lorem ipsum dolor sit amet', 'ipsum lorem dolor amet sit extra'],
    ];
    for (const [a, b] of cases) {
      const ops = diffWords(a, b);
      expect(apply(ops, 'delete')).toBe(a);
      expect(apply(ops, 'insert')).toBe(b);
    }
  });
  it('finds a shortest edit script at word level', () => {
    const ops = diffWords('the quick brown fox', 'the slow brown fox');
    expect(ops).toEqual([
      { type: 'equal', text: 'the ' },
      { type: 'delete', text: 'quick' },
      { type: 'insert', text: 'slow' },
      { type: 'equal', text: ' brown fox' },
    ]);
    expect(diffStats(diffWords('a b c d e f', 'a c e f g'))).toEqual({ added: 1, removed: 2 });
  });
  it('is minimal on the classic ABCABBA / CBABAC example (D = 5)', () => {
    const ops = myersDiff('ABCABBA'.split(''), 'CBABAC'.split(''));
    const d = ops.filter((o) => o.type !== 'equal').reduce((n, o) => n + o.text.length, 0);
    expect(d).toBe(5);
  });
  it('falls back to delete + insert past maxD', () => {
    const ops = myersDiff(['a', 'b', 'c'], ['x', 'y', 'z'], 1);
    expect(ops).toEqual([{ type: 'delete', text: 'abc' }, { type: 'insert', text: 'xyz' }]);
  });
});
