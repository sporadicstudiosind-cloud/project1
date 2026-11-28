// Port of server/src/algo/wilson.js (keep the two identical; the Node suite tests the algorithm).

export const WILSON_Z = 1.96;

/** Lower bound of the Wilson score interval for up / (up + down), in [0, 1]. No votes → 0. */
export function wilsonLowerBound(up: number, down: number, z = WILSON_Z): number {
  const u = Math.max(0, Number(up) || 0);
  const d = Math.max(0, Number(down) || 0);
  const n = u + d;
  if (n === 0) return 0;
  const p = u / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.max(0, (centre - margin) / (1 + z2 / n));
}

export type VoteTally = { id: number; up: number; down: number };
/** Wilson lower bound desc, then net votes desc, then newest first. */
export function compareByWilson(a: VoteTally, b: VoteTally): number {
  const s = wilsonLowerBound(b.up, b.down) - wilsonLowerBound(a.up, a.down);
  if (s !== 0) return s;
  const net = (b.up - b.down) - (a.up - a.down);
  if (net !== 0) return net;
  return b.id - a.id;
}
