import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { ForceSim, type SimLink } from './forceSim'
import { EDGE_STYLE, type EdgeType } from './types'

// SVG renderer for the social graph. React renders the elements once per data/filter change; while the simulation runs,
// positions are written straight to the DOM from requestAnimationFrame (no React re-render per frame), and the loop
// stops as soon as the layout has cooled. Wheel / pinch / buttons zoom, dragging the background pans, dragging a node
// moves it. One tab stop: arrow keys step through people, Enter opens the selected person, Escape clears.

export interface VNode {
  id: number
  label: string
  r: number
  /** Community tone: 'c0'..'c7' or 'c-none' (see SocialMap communityTone). Drives the node gradient. */
  tone: string
  /** Top-10% bridge score: drawn with an outer ring. */
  ring: boolean
  banned: boolean
  community: number
}
export interface VEdge {
  key: string
  type: EdgeType
  source: number
  target: number
  width: number
  directed: boolean
  /** Stroke colour: the source person's community. */
  color: string
  /** Declutter: hidden links stay in the tables but are not drawn. */
  hidden?: boolean
  title: string
}

export const TONES = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c-none'] as const

/** Radial gradient per community tone (light at the top-left, the tone at the rim) plus a soft drop shadow. */
export function ToneGradients({ prefix }: { prefix: string }) {
  return (
    <>
      {TONES.map((t) => (
        <radialGradient key={t} id={`${prefix}-${t}`} cx="35%" cy="30%" r="75%">
          <stop offset="0" style={{ stopColor: `color-mix(in srgb, var(--sg-${t}) 55%, #fff)` }} />
          <stop offset="1" style={{ stopColor: `var(--sg-${t})` }} />
        </radialGradient>
      ))}
      <filter id={`${prefix}-shadow`} x="-30%" y="-30%" width="160%" height="160%">
        <feDropShadow dx="0" dy="4" stdDeviation="5" floodColor="#000" floodOpacity="0.18" />
      </filter>
    </>
  )
}
export interface CanvasHandle {
  zoomBy: (factor: number) => void
  fit: () => void
  centreOn: (id: number) => void
}

const TYPE_OFFSET: Record<EdgeType, number> = { group: 0, dm: 9, reply: 18, mention: 27, reaction: 36 }
/** Only this many of the most-connected people are labelled (plus the hovered and selected person). */
const LABEL_TOP = 15

export function GraphCanvas({ nodes, edges, links, selected, onSelect, spot, ref, label }: {
  nodes: VNode[]
  edges: VEdge[]
  /** Combined undirected links that drive the layout springs. */
  links: SimLink[]
  selected: number | null
  onSelect: (id: number | null) => void
  /** A friend group or route picked in GraphInsights: lit while nobody is hovered. */
  spot?: { ids: Set<number>; pairs: Set<string> | null } | null
  ref?: Ref<CanvasHandle>
  label: string
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const viewRef = useRef<SVGGElement>(null)
  const simRef = useRef<ForceSim>(new ForceSim())
  const nodeEls = useRef(new Map<number, SVGGElement>())
  const edgeEls = useRef(new Map<string, SVGPathElement>())
  const view = useRef({ k: 1, tx: 0, ty: 0 })
  const userMoved = useRef(false)
  const raf = useRef<number | null>(null)
  const drag = useRef<{ id: number; pointer: number; startX: number; startY: number; moved: boolean } | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pan = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean; pinch: number | null; k: number } | null>(null)
  const [hover, setHover] = useState<number | null>(null)

  const edgesRef = useRef(edges)
  useLayoutEffect(() => { edgesRef.current = edges }, [edges])

  const size = () => {
    const el = wrapRef.current
    return { w: el?.clientWidth || 600, h: el?.clientHeight || 480 }
  }
  const applyView = () => {
    const { k, tx, ty } = view.current
    viewRef.current?.setAttribute('transform', `translate(${tx.toFixed(1)},${ty.toFixed(1)}) scale(${k.toFixed(4)})`)
  }
  const fitView = (smooth = false) => {
    const b = simRef.current.bounds()
    const { w, h } = size()
    const pad = 40
    const k = Math.max(0.15, Math.min(1.3, Math.min((w - pad * 2) / Math.max(1, b.x1 - b.x0), (h - pad * 2) / Math.max(1, b.y1 - b.y0))))
    const tx = w / 2 - ((b.x0 + b.x1) / 2) * k
    const ty = h / 2 - ((b.y0 + b.y1) / 2) * k
    const v = view.current
    const s = smooth ? 0.18 : 1
    view.current = { k: v.k + (k - v.k) * s, tx: v.tx + (tx - v.tx) * s, ty: v.ty + (ty - v.ty) * s }
    applyView()
  }

  /** Writes every node and edge position to the DOM. */
  const paint = useCallback(() => {
    const sim = simRef.current
    for (const [id, el] of nodeEls.current) {
      const p = sim.node(id)
      if (p) el.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`)
    }
    for (const e of edgesRef.current) {
      const el = edgeEls.current.get(e.key)
      const p = sim.node(e.source)
      const q = sim.node(e.target)
      if (!el || !p || !q) continue
      const dx = q.x - p.x
      const dy = q.y - p.y
      const d = Math.hypot(dx, dy) || 1
      const off = TYPE_OFFSET[e.type]
      const cx = (p.x + q.x) / 2 + (-dy / d) * off
      const cy = (p.y + q.y) / 2 + (dx / d) * off
      const u = (fx: number, fy: number, tx: number, ty: number, r: number) => {
        const l = Math.hypot(tx - fx, ty - fy) || 1
        return [fx + ((tx - fx) / l) * r, fy + ((ty - fy) / l) * r]
      }
      const [sx, sy] = u(p.x, p.y, cx, cy, p.r)
      const [ex, ey] = u(q.x, q.y, cx, cy, q.r + (e.directed ? 2 : 0))
      el.setAttribute('d', `M${sx.toFixed(1)},${sy.toFixed(1)}Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`)
    }
  }, [])

  const loop = useCallback(() => {
    const sim = simRef.current
    const running = sim.tick()
    paint()
    if (!userMoved.current) fitView(true)
    if (running || drag.current) raf.current = requestAnimationFrame(loop)
    else {
      raf.current = null
      if (!userMoved.current) fitView(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paint])
  const kick = useCallback(() => {
    if (raf.current == null) raf.current = requestAnimationFrame(loop)
  }, [loop])
  useEffect(() => () => { if (raf.current != null) cancelAnimationFrame(raf.current) }, [])

  // New nodes/links: rebuild the simulation (known people keep their place) and warm it up.
  const graphKey = `${nodes.map((n) => `${n.id}:${n.r.toFixed(1)}:${n.community}`).join(',')}|${links.map((l) => `${l.a}-${l.b}-${l.weight}`).join(',')}`
  useLayoutEffect(() => {
    const sim = simRef.current
    const fresh = sim.nodes.length === 0
    sim.setGraph(nodes.map((n) => ({ id: n.id, r: n.r, community: n.community })), links)
    sim.alpha = fresh ? 1 : Math.max(sim.alpha, 0.5)
    if (fresh) {
      // Settle most of the layout before the first paint so it does not fly in from the spiral.
      for (let i = 0; i < 120 && sim.tick(); i++) { /* warm-up */ }
      userMoved.current = false
      fitView(false)
    }
    paint()
    kick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphKey])
  // Edges can change style without changing the layout; repaint so new path elements get positions.
  useLayoutEffect(() => { paint() }, [edges, paint])

  const zoomAt = (sx: number, sy: number, f: number) => {
    const v = view.current
    const k = Math.max(0.1, Math.min(6, v.k * f))
    const wx = (sx - v.tx) / v.k
    const wy = (sy - v.ty) / v.k
    view.current = { k, tx: sx - wx * k, ty: sy - wy * k }
    userMoved.current = true
    applyView()
  }

  useImperativeHandle(ref, () => ({
    zoomBy: (f: number) => {
      const { w, h } = size()
      zoomAt(w / 2, h / 2, f)
    },
    fit: () => { userMoved.current = false; fitView(false) },
    centreOn: (id: number) => {
      const p = simRef.current.node(id)
      if (!p) return
      const { w, h } = size()
      const k = Math.max(view.current.k, 1.1)
      view.current = { k, tx: w / 2 - p.x * k, ty: h / 2 - p.y * k }
      userMoved.current = true
      applyView()
    },
  }))

  // The side panel opening (or a window resize) changes the canvas size: refit unless the user has zoomed or panned.
  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (!userMoved.current) fitView(false) })
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Wheel zoom needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = svg.getBoundingClientRect()
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const local = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onNodeDown = (e: React.PointerEvent, id: number) => {
    if (e.button !== 0) return
    e.stopPropagation()
    svgRef.current?.setPointerCapture(e.pointerId)
    const p = local(e)
    drag.current = { id, pointer: e.pointerId, startX: p.x, startY: p.y, moved: false }
  }
  const onDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    svgRef.current?.setPointerCapture(e.pointerId)
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    const v = view.current
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pan.current = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, tx: v.tx, ty: v.ty, moved: true, pinch: Math.hypot(a.x - b.x, a.y - b.y), k: v.k }
    } else if (!drag.current) {
      pan.current = { x: p.x, y: p.y, tx: v.tx, ty: v.ty, moved: false, pinch: null, k: v.k }
    }
  }
  const onMove = (e: React.PointerEvent) => {
    const p = local(e)
    const d = drag.current
    if (d && d.pointer === e.pointerId) {
      if (!d.moved && Math.hypot(p.x - d.startX, p.y - d.startY) < 4) return
      d.moved = true
      const v = view.current
      const n = simRef.current.node(d.id)
      if (n) { n.fx = (p.x - v.tx) / v.k; n.fy = (p.y - v.ty) / v.k }
      userMoved.current = true
      simRef.current.reheat(0.25)
      kick()
      return
    }
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, p)
    const s = pan.current
    if (!s) return
    if (s.pinch != null && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const k = Math.max(0.1, Math.min(6, (s.k * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, s.pinch)))
      const wx = (s.x - s.tx) / s.k
      const wy = (s.y - s.ty) / s.k
      view.current = { k, tx: mid.x - wx * k, ty: mid.y - wy * k }
      userMoved.current = true
      applyView()
      return
    }
    if (!s.moved && Math.hypot(p.x - s.x, p.y - s.y) < 4) return
    s.moved = true
    view.current = { ...view.current, tx: s.tx + p.x - s.x, ty: s.ty + p.y - s.y }
    userMoved.current = true
    applyView()
  }
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current
    if (d && d.pointer === e.pointerId) {
      const n = simRef.current.node(d.id)
      if (n) { n.fx = null; n.fy = null }
      drag.current = null
      if (!d.moved) onSelect(d.id)
      return
    }
    const s = pan.current
    pointers.current.delete(e.pointerId)
    if (pointers.current.size === 0) {
      if (s && !s.moved) onSelect(null)
      pan.current = null
    } else if (pointers.current.size === 1 && s) {
      const [rest] = [...pointers.current.values()]
      const v = view.current
      pan.current = { x: rest.x, y: rest.y, tx: v.tx, ty: v.ty, moved: true, pinch: null, k: v.k }
    }
  }

  // Keyboard: one tab stop; arrows step through people in name order.
  const order = useMemo(() => [...nodes].sort((a, b) => a.label.localeCompare(b.label)).map((n) => n.id), [nodes])
  const onKey = (e: KeyboardEvent) => {
    if (!order.length) return
    const at = selected == null ? -1 : order.indexOf(selected)
    let next: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = order[(at + 1) % order.length]
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = order[(at - 1 + order.length) % order.length]
    else if (e.key === 'Home') next = order[0]
    else if (e.key === 'End') next = order[order.length - 1]
    else if (e.key === 'Escape' && selected != null) { e.preventDefault(); e.stopPropagation(); onSelect(null); return }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); const { w, h } = size(); zoomAt(w / 2, h / 2, 1.25); return }
    else if (e.key === '-') { e.preventDefault(); const { w, h } = size(); zoomAt(w / 2, h / 2, 0.8); return }
    if (next == null) return
    e.preventDefault()
    onSelect(next)
  }

  // Highlight: the selected (or hovered) person and their direct links.
  const lit = hover == null ? spot ?? null : null
  const focus = lit ? null : hover ?? selected
  const near = useMemo(() => {
    if (lit) return lit.ids
    if (focus == null) return null
    const s = new Set<number>([focus])
    for (const e of edges) {
      if (e.source === focus) s.add(e.target)
      if (e.target === focus) s.add(e.source)
    }
    return s
  }, [focus, edges, lit])
  const topIds = useMemo(() => new Set(
    [...nodes].sort((a, b) => b.r - a.r || a.id - b.id).slice(0, LABEL_TOP).map((n) => n.id),
  ), [nodes])

  return (
    <div className="sg-canvas" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="sg-svg"
        role="group"
        tabIndex={0}
        aria-label={label}
        aria-describedby="sg-canvas-help"
        data-testid="graph-svg"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
      >
        <defs>
          <ToneGradients prefix="sg-fill" />
          <marker id="sg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M0,1 L10,5 L0,9 z" className="sg-arrow" />
          </marker>
        </defs>
        <g ref={viewRef}>
          <g className="sg-edges">
            {edges.filter((e) => !e.hidden).map((e) => {
              const hot = lit
                ? lit.ids.has(e.source) && lit.ids.has(e.target) && (!lit.pairs || lit.pairs.has(`${Math.min(e.source, e.target)}-${Math.max(e.source, e.target)}`))
                : focus != null && (e.source === focus || e.target === focus)
              const dim = (lit != null || focus != null) && !hot
              return (
                <path
                  key={e.key}
                  ref={(el) => { if (el) edgeEls.current.set(e.key, el); else edgeEls.current.delete(e.key) }}
                  className={`sg-edge${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}`}
                  style={{ stroke: e.color }}
                  strokeWidth={e.width}
                  strokeDasharray={EDGE_STYLE[e.type].dash || undefined}
                  markerEnd={e.directed ? 'url(#sg-arrow)' : undefined}
                  data-type={e.type}
                >
                  <title>{e.title}</title>
                </path>
              )
            })}
          </g>
          <g className="sg-nodes">
            {nodes.map((n) => {
              const isSel = n.id === selected
              const dim = near != null && !near.has(n.id)
              const showLabel = isSel || hover === n.id || topIds.has(n.id) || (lit != null && lit.ids.size <= 30 && lit.ids.has(n.id))
              return (
                <g
                  key={n.id}
                  ref={(el) => { if (el) nodeEls.current.set(n.id, el); else nodeEls.current.delete(n.id) }}
                  className={`sg-node${isSel ? ' is-selected' : ''}${dim ? ' is-dim' : ''}${n.banned ? ' is-banned' : ''}`}
                  data-testid="graph-node"
                  data-id={n.id}
                  onPointerDown={(e) => onNodeDown(e, n.id)}
                  onPointerEnter={() => setHover(n.id)}
                  onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                >
                  <title>{n.label}</title>
                  {n.ring && <circle className="sg-ring" r={n.r + 4.5} />}
                  {isSel && <circle className="sg-sel" r={n.r + (n.ring ? 9 : 5)} />}
                  <circle className="sg-dot" r={n.r} fill={`url(#sg-fill-${n.tone})`} />
                  {n.banned && <path className="sg-ban" d={`M${-n.r * 0.6},${-n.r * 0.6}L${n.r * 0.6},${n.r * 0.6}`} />}
                  {showLabel && <text className="sg-label" y={n.r + 13}>{n.label}</text>}
                </g>
              )
            })}
          </g>
        </g>
      </svg>
      <p id="sg-canvas-help" className="sr-only">
        Arrow keys move between people in name order and open their details. Plus and minus zoom. Escape clears the selection. The tables after the graph list every person and link.
      </p>
    </div>
  )
}
