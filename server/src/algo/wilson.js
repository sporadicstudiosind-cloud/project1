// Wilson score interval lower bound for a Bernoulli proportion (up / (up + down)).
// Mirrored in worker/src/algo/wilson.ts. Used to rank the Suggestion box ("Top"): a suggestion with 40 up / 5 down
// outranks one with 2 up / 0 down, because the lower bound accounts for how few votes the latter has.

/** z for a two-sided 95% confidence interval. */
export const WILSON_Z = 1.96;

/** Lower bound of the Wilson score interval, in [0, 1]. No votes → 0. */
export function wilsonLowerBound(up, down, z = WILSON_Z) {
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

/**
 * Sort comparator for {id, up, down}: Wilson lower bound desc, then net votes desc, then newest first.
 * Pure, so the Node and Worker "Top" endpoints order identically.
 */
export function compareByWilson(a, b) {
  const s = wilsonLowerBound(b.up, b.down) - wilsonLowerBound(a.up, a.down);
  if (s !== 0) return s;
  const net = (b.up - b.down) - (a.up - a.down);
  if (net !== 0) return net;
  return b.id - a.id;
}
