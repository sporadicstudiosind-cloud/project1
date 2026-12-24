import { describe, it, expect } from 'vitest';
import { callFull } from '../src/voice.js';

describe('room in a call', () => {
  it('computers fit 8, phones only join calls of up to 3', () => {
    expect(callFull(7, false, false)).toBeNull();
    expect(callFull(8, false, false)).toMatch(/full/);
    expect(callFull(2, false, true)).toBeNull();
    expect(callFull(3, false, true)).toMatch(/Phones can only join/);
  });
  it('one phone in the call keeps it at 3 for everyone', () => {
    expect(callFull(2, true, false)).toBeNull();
    expect(callFull(3, true, false)).toMatch(/on a phone/);
  });
});
