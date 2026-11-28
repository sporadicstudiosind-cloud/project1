// Word-level diff with Myers' O(ND) algorithm ("An O(ND) Difference Algorithm and Its Variations", 1986).
// Used by the edit-history sheet to show what changed between two revisions of a message.
// Tested from the server suite (server/test/algo.test.js imports this file directly).

export type DiffOp = { type: 'equal' | 'insert' | 'delete'; text: string }

/** Words and the whitespace between them, so joining every token gives back the original text. */
export function tokenizeWords(text: string): string[] {
  return text.match(/\s+|[^\s]+/g) ?? []
}

/**
 * Shortest edit script from `a` to `b` (arrays of tokens) as a list of ops in order. Equal runs keep `a`'s tokens.
 * `maxD` bounds the work: past it the remainder is reported as one delete + one insert (still a correct, if coarse, diff).
 */
export function myersDiff(a: readonly string[], b: readonly string[], maxD = 2000): DiffOp[] {
  // Common prefix / suffix are trivially equal and make the core loop much smaller for typical edits.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const out: DiffOp[] = []
  const push = (type: DiffOp['type'], text: string) => {
    if (!text) return
    const last = out[out.length - 1]
    if (last && last.type === type) last.text += text
    else out.push({ type, text })
  }
  push('equal', a.slice(0, start).join(''))
  const A = a.slice(start, endA)
  const B = b.slice(start, endB)
  for (const op of core(A, B, maxD)) push(op.type, op.text)
  push('equal', a.slice(endA).join(''))
  return out
}

function core(A: readonly string[], B: readonly string[], maxD: number): DiffOp[] {
  const N = A.length
  const M = B.length
  if (N === 0 && M === 0) return []
  if (N === 0) return [{ type: 'insert', text: B.join('') }]
  if (M === 0) return [{ type: 'delete', text: A.join('') }]
  const MAX = N + M
  const offset = MAX
  // V[k + offset] = furthest x reached on diagonal k. `trace[d]` is V before step d (for the backtrack).
  const V = new Int32Array(2 * MAX + 2)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= Math.min(MAX, maxD); d++) {
    trace.push(V.slice(offset - d, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && V[offset + k - 1] < V[offset + k + 1])) x = V[offset + k + 1] // down: insertion
      else x = V[offset + k - 1] + 1 // right: deletion
      let y = x - k
      while (x < N && y < M && A[x] === B[y]) {
        x++
        y++
      }
      V[offset + k] = x
      if (x >= N && y >= M) {
        found = d
        break
      }
    }
    if (found >= 0) break
  }
  if (found < 0) return [{ type: 'delete', text: A.join('') }, { type: 'insert', text: B.join('') }]

  // Backtrack from (N, M) through the saved frontiers, collecting ops in reverse.
  const rev: DiffOp[] = []
  let x = N
  let y = M
  for (let d = found; d > 0; d--) {
    const prev = trace[d] // V as it was before step d; index k maps to k + d (slice started at offset - d)
    const at = (k: number) => prev[k + d]
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const prevK = down ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      rev.push({ type: 'equal', text: A[x - 1] })
      x--
      y--
    }
    if (down) rev.push({ type: 'insert', text: B[prevY] })
    else rev.push({ type: 'delete', text: A[prevX] })
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) {
    rev.push({ type: 'equal', text: A[x - 1] })
    x--
    y--
  }
  return rev.reverse()
}

/** Word-level diff of two strings. Whitespace-only changes between words are folded into the neighbouring op. */
export function diffWords(before: string, after: string): DiffOp[] {
  return myersDiff(tokenizeWords(before), tokenizeWords(after))
}

/** Edit distance (inserted + deleted tokens) of an op list; handy for tests and summaries. */
export function diffStats(ops: readonly DiffOp[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const op of ops) {
    const words = tokenizeWords(op.text).filter((t) => !/^\s+$/.test(t)).length
    if (op.type === 'insert') added += words
    else if (op.type === 'delete') removed += words
  }
  return { added, removed }
}
