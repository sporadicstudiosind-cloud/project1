// A small force-directed layout: many-body repulsion, weighted springs, a pull to the centre and a weaker pull towards
// each community's centre, with velocity decay and cooling (alpha). The caller steps it from requestAnimationFrame and
// stops when it has cooled (alpha < ALPHA_MIN). Repulsion is O(n²), which is fine for a few hundred people.

export interface SimNode {
  id: number
  x: number
  y: number
  vx: number
  vy: number
  r: number
  community: number
  /** Pinned position while dragged. */
  fx: number | null
  fy: number | null
}
export interface SimLink {
  a: number
  b: number
  weight: number
}

export const ALPHA_MIN = 0.004
const CHARGE = 430

export class ForceSim {
  nodes: SimNode[] = []
  private index = new Map<number, number>()
  private links: { i: number; j: number; len: number; k: number }[] = []
  alpha = 1
  private alphaDecay = 0.022
  private velocityDecay = 0.42

  /** Replaces nodes and links. Known ids keep their positions; new ones are placed on a spiral by community. */
  setGraph(nodes: { id: number; r: number; community: number }[], links: SimLink[]) {
    const old = new Map(this.nodes.map((n) => [n.id, n]))
    const sorted = [...nodes].sort((p, q) => p.community - q.community || p.id - q.id)
    const spread = 18 * Math.sqrt(nodes.length + 1)
    this.nodes = sorted.map((n, k) => {
      const prev = old.get(n.id)
      if (prev) return { ...prev, r: n.r, community: n.community }
      // Phyllotaxis spiral: deterministic, evenly spread, communities adjacent.
      const ang = k * 2.39996323
      const rad = spread * Math.sqrt((k + 0.5) / Math.max(1, nodes.length))
      return { id: n.id, x: rad * Math.cos(ang), y: rad * Math.sin(ang), vx: 0, vy: 0, r: n.r, community: n.community, fx: null, fy: null }
    })
    this.index = new Map(this.nodes.map((n, i) => [n.id, i]))
    const maxW = Math.max(1, ...links.map((l) => l.weight))
    this.links = []
    for (const l of links) {
      const i = this.index.get(l.a)
      const j = this.index.get(l.b)
      if (i === undefined || j === undefined) continue
      const s = Math.log1p(l.weight) / Math.log1p(maxW) // 0..1
      this.links.push({ i, j, len: 190 - 100 * s, k: 0.03 + 0.09 * s })
    }
  }

  node(id: number): SimNode | undefined {
    const i = this.index.get(id)
    return i === undefined ? undefined : this.nodes[i]
  }

  reheat(alpha = 0.6) { this.alpha = Math.max(this.alpha, alpha) }
  get running() { return this.alpha >= ALPHA_MIN }

  /** One step. Returns false once cooled. */
  tick(): boolean {
    if (this.alpha < ALPHA_MIN) return false
    const ns = this.nodes
    const n = ns.length
    const a = this.alpha
    // Many-body repulsion (falls off with distance, capped range) plus a collision push so circles do not overlap.
    for (let i = 0; i < n; i++) {
      const p = ns[i]
      for (let j = i + 1; j < n; j++) {
        const q = ns[j]
        let dx = q.x - p.x
        let dy = q.y - p.y
        let d2 = dx * dx + dy * dy
        if (d2 > 640000) continue
        if (d2 < 1) { dx = (i - j) * 0.1 || 0.1; dy = 0.1; d2 = dx * dx + dy * dy }
        const minD = p.r + q.r + 6
        const d = Math.sqrt(d2)
        const f = (CHARGE * a) / d + (d < minD ? (minD - d) * 0.3 * a : 0)
        const ux = (dx / d) * f
        const uy = (dy / d) * f
        p.vx -= ux; p.vy -= uy
        q.vx += ux; q.vy += uy
      }
    }
    // Springs.
    for (const l of this.links) {
      const p = ns[l.i]
      const q = ns[l.j]
      const dx = q.x - p.x
      const dy = q.y - p.y
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01
      const f = ((d - l.len) / d) * l.k * a
      p.vx += dx * f; p.vy += dy * f
      q.vx -= dx * f; q.vy -= dy * f
    }
    // Community centres (a gentle pull keeps clusters together) and the global centre.
    const cx = new Map<number, [number, number, number]>()
    for (const p of ns) { const c = cx.get(p.community) ?? [0, 0, 0]; c[0] += p.x; c[1] += p.y; c[2] += 1; cx.set(p.community, c) }
    for (const p of ns) {
      const c = cx.get(p.community)!
      if (c[2] > 1) { p.vx += (c[0] / c[2] - p.x) * 0.022 * a; p.vy += (c[1] / c[2] - p.y) * 0.022 * a }
      p.vx -= p.x * 0.012 * a
      p.vy -= p.y * 0.012 * a
    }
    for (const p of ns) {
      if (p.fx != null && p.fy != null) { p.x = p.fx; p.y = p.fy; p.vx = 0; p.vy = 0; continue }
      p.vx *= 1 - this.velocityDecay
      p.vy *= 1 - this.velocityDecay
      p.x += p.vx
      p.y += p.vy
    }
    this.alpha += (0 - this.alpha) * this.alphaDecay
    return this.alpha >= ALPHA_MIN
  }

  /** Bounding box of every node (with radii), for "fit to screen". */
  bounds() {
    if (!this.nodes.length) return { x0: -100, y0: -100, x1: 100, y1: 100 }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const p of this.nodes) { x0 = Math.min(x0, p.x - p.r); y0 = Math.min(y0, p.y - p.r); x1 = Math.max(x1, p.x + p.r); y1 = Math.max(y1, p.y + p.r + 18) } // + the name label under the circle
    return { x0, y0, x1, y1 }
  }
}
