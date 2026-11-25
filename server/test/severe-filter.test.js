import { describe, it, expect } from 'vitest';
import { findSevere, isTrivial } from '../src/severe-filter.js';

// Inputs are base64 so no slur or explicit term appears in readable form in the repo or test output.
const dec = (s) => Buffer.from(s, 'base64').toString('utf8');
const BLOCKED = ["bjFnZzNy","TiBJIEcgRyBFIFI=","c2VuZCBudWRlcw==","cDBybmh1Yg==","Z28ga2lsbCB5b3Vyc2VsZg==","aDBybnk="];
const ALLOWED = ["aGVsbG8gZnJpZW5k","TmlnZXIgcml2ZXI=","dGhpcyBpcyBhbmFseXNpcw==","cmFjY29vbg==","c3BpY2UgaXMgbmljZQ==","U2N1bnRob3JwZQ==","c2VlIHlvdSBhdCA2"];

describe('built-in severe filter', () => {
  it('blocks slurs, threats and sexual terms, including evasions', () => {
    for (const s of BLOCKED) expect(findSevere(dec(s))?.tier, 'case ' + s).toBe('block');
  });
  it('leaves innocent words alone', () => {
    for (const s of ALLOWED) expect(findSevere(dec(s)), 'case ' + s).toBeNull();
  });
  it('skips AI for trivial replies only', () => {
    expect(isTrivial('ok')).toBe(true);
    expect(isTrivial('😂😂')).toBe(true);
    expect(isTrivial('ok see you at 6')).toBe(false);
  });
});
