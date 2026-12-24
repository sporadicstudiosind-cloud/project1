// Social graph algorithms for Admin → Social graph. Pure functions, no imports, no DOM: the admin page runs them in the
// browser (so toggling edge types or the minimum weight recomputes everything without a request), and
// server/test/graph.test.js imports this exact file to test them on small known graphs.
//
//   combine()        directed/typed edges -> one undirected weighted edge per pair (weights summed)
//   louvain()        community detection (modularity, deterministic order -> stable colours)
//   betweenness()    Brandes' algorithm on the undirected weighted graph, distance = 1 / weight ("bridge" score)
//   degrees()        degree and weighted degree ("hub" score)
//   reciprocity()    per pair and direction: A->B vs B->A counts across the directed types

export interface TypedEdge {
  type: string
  source: number
  target: number
  weight: number
  directed: boolean
}
export interface PairEdge {
  a: number
  b: number
  weight: number
}

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)

/** One undirected edge per unordered pair, weights summed over every type and direction. Self-links are dropped. */
export function combine(edges: readonly TypedEdge[]): PairEdge[] {
  const by = new Map<string, PairEdge>()
  for (const e of edges) {
    if (e.source === e.target || !(e.weight > 0)) continue
    const k = pairKey(e.source, e.target)
    const cur = by.get(k)
    if (cur) cur.weight += e.weight
    else by.set(k, { a: Math.min(e.source, e.target), b: Math.max(e.source, e.target), weight: e.weight })
  }
  return [...by.values()].sort((x, y) => x.a - y.a || x.b - y.b)
}

/** Weighted adjacency lists over node indexes (ids that are not in `ids` are ignored). */
function adjacency(ids: readonly number[], edges: readonly PairEdge[]) {
  const index = new Map(ids.map((id, i) => [id, i]))
  const adj: Map<number, number>[] = ids.map(() => new Map())
  for (const e of edges) {
    const i = index.get(e.a)
    const j = index.get(e.b)
    if (i === undefined || j === undefined || i === j || !(e.weight > 0)) continue
    adj[i].set(j, (adj[i].get(j) ?? 0) + e.weight)
    adj[j].set(i, (adj[j].get(i) ?? 0) + e.weight)
  }
  return adj
}

/**
 * Louvain community detection. Returns id -> community number. Nodes are visited in the order given (pass ids sorted)
 * and ties keep the current community, so the result is deterministic. Communities are numbered by size (largest is
 * 0), then by their smallest member's position, so colours stay put between refreshes. People with no links each get
 * their own community.
 */
export function louvain(ids: readonly number[], edges: readonly PairEdge[]): Map<number, number> {
  // adj[i]: neighbour -> weight; a self-loop holds twice the internal weight (so k_i = sum of the row).
  let adj = adjacency(ids, edges)
  // membership[original index] = index of its node at the current level
  const membership = ids.map((_, i) => i)
  for (let level = 0; level < 20; level++) {
    const n = adj.length
    const k = adj.map((row) => [...row.values()].reduce((s, w) => s + w, 0))
    const m2 = k.reduce((s, w) => s + w, 0)
    if (m2 === 0) break
    const comm = Array.from({ length: n }, (_, i) => i)
    const tot = [...k]
    let improved = false
    for (let pass = 0; pass < 100; pass++) {
      let moved = false
      for (let i = 0; i < n; i++) {
        const ci = comm[i]
        const toComm = new Map<number, number>()
        for (const [j, w] of adj[i]) if (j !== i) toComm.set(comm[j], (toComm.get(comm[j]) ?? 0) + w)
        tot[ci] -= k[i]
        let best = ci
        let bestGain = (toComm.get(ci) ?? 0) - (tot[ci] * k[i]) / m2
        for (const [c, kin] of toComm) {
          const gain = kin - (tot[c] * k[i]) / m2
          if (gain > bestGain + 1e-12) {
            best = c
            bestGain = gain
          }
        }
        tot[best] += k[i]
        comm[i] = best
        if (best !== ci) moved = true
      }
      if (!moved) break
      improved = true
    }
    if (!improved) break
    // Aggregate: one node per community.
    const renum = new Map<number, number>()
    for (let i = 0; i < n; i++) if (!renum.has(comm[i])) renum.set(comm[i], renum.size)
    const next: Map<number, number>[] = Array.from({ length: renum.size }, () => new Map())
    for (let i = 0; i < n; i++) {
      const ci = renum.get(comm[i])!
      for (const [j, w] of adj[i]) {
        const cj = renum.get(comm[j])!
        next[ci].set(cj, (next[ci].get(cj) ?? 0) + w)
      }
    }
    for (let o = 0; o < membership.length; o++) membership[o] = renum.get(comm[membership[o]])!
    adj = next
    if (next.length === n) break
  }
  // Stable numbering: largest community first, then by first member.
  const groups = new Map<number, number[]>()
  membership.forEach((c, i) => {
    if (!groups.has(c)) groups.set(c, [])
    groups.get(c)!.push(i)
  })
  const ordered = [...groups.values()].sort((x, y) => y.length - x.length || x[0] - y[0])
  const out = new Map<number, number>()
  ordered.forEach((members, c) => members.forEach((i) => out.set(ids[i], c)))
  return out
}

/** Modularity of a partition (for tests and the summary). */
export function modularity(ids: readonly number[], edges: readonly PairEdge[], community: Map<number, number>): number {
  const adj = adjacency(ids, edges)
  const k = adj.map((row) => [...row.values()].reduce((s, w) => s + w, 0))
  const m2 = k.reduce((s, w) => s + w, 0)
  if (m2 === 0) return 0
  let q = 0
  for (let i = 0; i < ids.length; i++) {
    for (let j = 0; j < ids.length; j++) {
      if (community.get(ids[i]) !== community.get(ids[j])) continue
      q += (adj[i].get(j) ?? 0) - (k[i] * k[j]) / m2
    }
  }
  return q / m2
}

/** Minimal binary heap of [priority, node] pairs (smallest priority first). */
class Heap {
  private items: [number, number][] = []
  get size() { return this.items.length }
  push(item: [number, number]) {
    const a = this.items
    a.push(item)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p][0] <= a[i][0]) break
      ;[a[p], a[i]] = [a[i], a[p]]
      i = p
    }
  }
  pop(): [number, number] | undefined {
    const a = this.items
    if (!a.length) return undefined
    const top = a[0]
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let s = i
        if (l < a.length && a[l][0] < a[s][0]) s = l
        if (r < a.length && a[r][0] < a[s][0]) s = r
        if (s === i) break
        ;[a[s], a[i]] = [a[i], a[s]]
        i = s
      }
    }
    return top
  }
}

/**
 * Brandes' betweenness centrality on the undirected weighted graph, where a stronger link is a shorter one
 * (distance = 1 / weight). Returns id -> {raw, normalized}: raw counts each unordered pair once; normalized divides by
 * the number of pairs that do not include the node, (n-1)(n-2)/2, so it is 0..1.
 */
export function betweenness(ids: readonly number[], edges: readonly PairEdge[]): Map<number, { raw: number; normalized: number }> {
  const n = ids.length
  const adj = adjacency(ids, edges).map((row) => [...row].map(([j, w]) => [j, 1 / w] as [number, number]))
  const cb = new Array<number>(n).fill(0)
  const EPS = 1e-9
  for (let s = 0; s < n; s++) {
    if (!adj[s].length) continue
    const stack: number[] = []
    const pred: number[][] = Array.from({ length: n }, () => [])
    const sigma = new Array<number>(n).fill(0)
    const dist = new Array<number>(n).fill(Infinity)
    const done = new Array<boolean>(n).fill(false)
    sigma[s] = 1
    dist[s] = 0
    const heap = new Heap()
    heap.push([0, s])
    while (heap.size) {
      const [d, v] = heap.pop()!
      if (done[v] || d > dist[v] + EPS) continue
      done[v] = true
      stack.push(v)
      for (const [w, len] of adj[v]) {
        const alt = dist[v] + len
        if (alt < dist[w] - EPS) {
          dist[w] = alt
          sigma[w] = sigma[v]
          pred[w] = [v]
          heap.push([alt, w])
        } else if (Math.abs(alt - dist[w]) <= EPS && !done[w]) {
          sigma[w] += sigma[v]
          pred[w].push(v)
        }
      }
    }
    const delta = new Array<number>(n).fill(0)
    while (stack.length) {
      const w = stack.pop()!
      for (const v of pred[w]) delta[v] += (sigma[v] / sigma[w]) * (1 + delta[w])
      if (w !== s) cb[w] += delta[w]
    }
  }
  const pairs = ((n - 1) * (n - 2)) / 2
  const out = new Map<number, { raw: number; normalized: number }>()
  ids.forEach((id, i) => {
    const raw = cb[i] / 2 // every unordered pair was counted from both ends
    out.set(id, { raw, normalized: pairs > 0 ? raw / pairs : 0 })
  })
  return out
}

/** Degree (distinct people linked) and weighted degree (sum of link weights) per id. */
export function degrees(ids: readonly number[], edges: readonly PairEdge[]): Map<number, { degree: number; weighted: number }> {
  const out = new Map(ids.map((id) => [id, { degree: 0, weighted: 0 }]))
  for (const e of edges) {
    const a = out.get(e.a)
    const b = out.get(e.b)
    if (!a || !b || e.a === e.b) continue
    a.degree += 1
    b.degree += 1
    a.weighted += e.weight
    b.weighted += e.weight
  }
  return out
}

export interface Reciprocity {
  a: number
  b: number
  /** a -> b and b -> a, summed over the directed types given. */
  ab: number
  ba: number
  total: number
  /** min / max: 1 is perfectly mutual, 0 is entirely one-way. */
  balance: number
}

/** A->B vs B->A per unordered pair over the directed edges (undirected ones are ignored). Sorted most one-sided first. */
export function reciprocity(edges: readonly TypedEdge[]): Reciprocity[] {
  const by = new Map<string, Reciprocity>()
  for (const e of edges) {
    if (!e.directed || e.source === e.target || !(e.weight > 0)) continue
    const a = Math.min(e.source, e.target)
    const b = Math.max(e.source, e.target)
    const k = `${a}:${b}`
    let r = by.get(k)
    if (!r) by.set(k, (r = { a, b, ab: 0, ba: 0, total: 0, balance: 0 }))
    if (e.source === a) r.ab += e.weight
    else r.ba += e.weight
    r.total += e.weight
  }
  const list = [...by.values()]
  for (const r of list) r.balance = Math.max(r.ab, r.ba) ? Math.min(r.ab, r.ba) / Math.max(r.ab, r.ba) : 0
  return list.sort((x, y) => Math.abs(y.ab - y.ba) - Math.abs(x.ab - x.ba) || y.total - x.total || x.a - y.a || x.b - y.b)
}

/** Smallest value in the top `fraction` of scores (> 0 only), or Infinity when nobody scores. */
export function topThreshold(values: readonly number[], fraction = 0.1): number {
  const positive = values.filter((v) => v > 0).sort((a, b) => b - a)
  if (!positive.length) return Infinity
  const count = Math.max(1, Math.ceil(values.length * fraction))
  return positive[Math.min(count, positive.length) - 1]
}

/** How two people are connected: the fewest steps, and among those the strongest links. Null when nothing links them. */
export function route(pairs: readonly PairEdge[], from: number, to: number): number[] | null {
  if (from === to) return [from]
  const adj = new Map<number, [number, number][]>()
  const add = (a: number, b: number, w: number) => { const l = adj.get(a); if (l) l.push([b, w]); else adj.set(a, [[b, w]]) }
  for (const p of pairs) { add(p.a, p.b, p.weight); add(p.b, p.a, p.weight) }
  // Level by level; `cost` adds 1/weight, so strong links win between routes of the same length.
  const cost = new Map([[from, 0]])
  const back = new Map<number, number>()
  let level = [from]
  while (level.length && !back.has(to)) {
    const next = new Map<number, { cost: number; via: number }>()
    for (const a of level) for (const [b, w] of adj.get(a) ?? []) {
      if (cost.has(b)) continue
      const c = cost.get(a)! + 1 / w
      const cur = next.get(b)
      if (!cur || c < cur.cost || (c === cur.cost && a < cur.via)) next.set(b, { cost: c, via: a })
    }
    for (const [b, n] of next) { cost.set(b, n.cost); back.set(b, n.via) }
    level = [...next.keys()]
  }
  if (!back.has(to)) return null
  const out = [to]
  while (out[0] !== from) out.unshift(back.get(out[0])!)
  return out
}

export interface Change { a: number; b: number; week: number; usual: number }
/**
 * Who talks more or less than usual: the last 7 days against the weekly average of the 23 days before them. Only counted
 * actions (DMs, replies, mentions, reactions); sharing a group has no date. Small numbers are left out as noise.
 */
export function changes(week: readonly TypedEdge[], month: readonly TypedEdge[]): { closer: Change[]; apart: Change[] } {
  const dated = (l: readonly TypedEdge[]) => combine(l.filter((e) => e.type !== 'group'))
  const recent = new Map(dated(week).map((p) => [pairKey(p.a, p.b), p.weight]))
  const all = dated(month).map((p) => {
    const w = recent.get(pairKey(p.a, p.b)) ?? 0
    return { a: p.a, b: p.b, week: w, usual: (Math.max(0, p.weight - w) / 23) * 7 }
  })
  const by = (x: Change, y: Change) => Math.abs(y.week - y.usual) - Math.abs(x.week - x.usual) || x.a - y.a || x.b - y.b
  return {
    closer: all.filter((c) => c.week >= 5 && c.week >= c.usual * 1.5).sort(by),
    apart: all.filter((c) => c.usual >= 5 && c.week <= c.usual * 0.5).sort(by),
  }
}
