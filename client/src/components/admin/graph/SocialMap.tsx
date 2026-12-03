import { useMemo, useState } from 'react'
import type { GraphNode } from './types'

// Admin → Social graph → "Social map": one bubble per community (friend group) instead of one dot per person.
// Same data as the graph view (communities from graphAlgo.ts). The layout is a short deterministic force simulation
// over a golden-angle start, so it does not move between renders.

const PALETTE = 8
/** Community colours (light / dark) from graph.css. People in a community of one are neutral grey. */
export const communityColor = (c: number, size: number) => (size >= 2 && c < PALETTE ? `var(--sg-c${c})` : 'var(--sg-c-none)')

const LONERS = -1
const PAD = 14
const LINE = 14
const nameOf = (n: GraphNode | undefined) => n?.displayName || n?.username || 'Someone'
const short = (s: string, max = 12) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

interface Bubble { key: number; members: number[]; r: number; x: number; y: number }
interface Props {
  ids: number[]
  links: { a: number; b: number; weight: number }[]
  community: Map<number, number>
  communitySize: Map<number, number>
  degree: Map<number, { degree: number; weighted: number }>
  nodeById: Map<number, GraphNode>
  onSelect: (id: number) => void
}

export function SocialMap({ ids, links, community, communitySize, degree, nodeById, onSelect }: Props) {
  const [sel, setSel] = useState<number | null>(null)
  const model = useMemo(() => {
    // Group people by community; everyone in a community of one goes into the Loners bubble.
    const keyOf = new Map<number, number>()
    const groups = new Map<number, number[]>()
    for (const id of ids) {
      const c = community.get(id) ?? LONERS
      const key = (communitySize.get(c) ?? 1) >= 2 ? c : LONERS
      keyOf.set(id, key)
      const g = groups.get(key)
      if (g) g.push(id)
      else groups.set(key, [id])
    }
    const rank = (a: number, b: number) => (degree.get(b)?.weighted ?? 0) - (degree.get(a)?.weighted ?? 0) || a - b
    const list = [...groups].map(([key, members]) => ({ key, members: members.sort(rank) }))
      .sort((x, y) => y.members.length - x.members.length || x.key - y.key)
    const maxSize = Math.max(1, ...list.map((g) => g.members.length))
    const bubbles: Bubble[] = list.map((g, i) => {
      const spiral = 44 * Math.sqrt(i)
      return {
        key: g.key,
        members: g.members,
        r: 40 + 36 * Math.sqrt(g.members.length / maxSize),
        x: spiral * Math.cos(i * 2.39996),
        y: spiral * Math.sin(i * 2.39996),
      }
    })

    // Links between different groups, summed per pair; tiny ones are skipped.
    const index = new Map(bubbles.map((b, i) => [b.key, i]))
    const agg = new Map<string, { a: number; b: number; w: number }>()
    for (const l of links) {
      const ka = keyOf.get(l.a)
      const kb = keyOf.get(l.b)
      if (ka === undefined || kb === undefined || ka === kb) continue
      const ia = index.get(ka)!
      const ib = index.get(kb)!
      const a = Math.min(ia, ib)
      const b = Math.max(ia, ib)
      const k = `${a}:${b}`
      const cur = agg.get(k)
      if (cur) cur.w += l.weight
      else agg.set(k, { a, b, w: l.weight })
    }
    const all = [...agg.values()]
    const maxW = Math.max(1, ...all.map((e) => e.w))
    const minKeep = Math.max(Math.min(2, maxW), maxW * 0.05)
    const edges = all.filter((e) => e.w >= minKeep).map((e) => ({ a: e.a, b: e.b, t: e.w / maxW }))

    // Simple layout: push overlapping bubbles apart, pull linked groups together, drift toward the centre.
    for (let iter = 0; iter < 300; iter++) {
      for (let i = 0; i < bubbles.length; i++) {
        for (let j = i + 1; j < bubbles.length; j++) {
          const A = bubbles[i]
          const B = bubbles[j]
          let dx = B.x - A.x
          let dy = B.y - A.y
          const d = Math.hypot(dx, dy) || 0.01
          const min = A.r + B.r + PAD
          if (d >= min) continue
          dx /= d
          dy /= d
          const push = (min - d) / 2
          A.x -= dx * push
          A.y -= dy * push
          B.x += dx * push
          B.y += dy * push
        }
      }
      for (const e of edges) {
        const A = bubbles[e.a]
        const B = bubbles[e.b]
        const k = 0.03 * e.t
        const dx = (B.x - A.x) * k
        const dy = (B.y - A.y) * k
        A.x += dx
        A.y += dy
        B.x -= dx
        B.y -= dy
      }
      if (iter < 200) for (const b of bubbles) { b.x *= 0.995; b.y *= 0.995 }
    }
    const minX = Math.min(...bubbles.map((b) => b.x - b.r)) - PAD
    const minY = Math.min(...bubbles.map((b) => b.y - b.r)) - PAD
    const maxX = Math.max(...bubbles.map((b) => b.x + b.r)) + PAD
    const maxY = Math.max(...bubbles.map((b) => b.y + b.r)) + PAD
    return { bubbles, edges, vb: `${minX} ${minY} ${maxX - minX} ${maxY - minY}` }
  }, [ids, links, community, communitySize, degree])

  const current = model.bubbles.find((b) => b.key === sel)
  const toggle = (key: number) => setSel((s) => (s === key ? null : key))

  return (
    <div className="sg-map">
      <svg className="sg-map-svg" viewBox={model.vb} role="group" aria-label={`Social map: ${model.bubbles.length} groups`}>
        {model.edges.map((e) => {
          const A = model.bubbles[e.a]
          const B = model.bubbles[e.b]
          return <line key={`${e.a}-${e.b}`} x1={A.x} y1={A.y} x2={B.x} y2={B.y} className="sg-bridge" strokeWidth={1 + 7 * Math.sqrt(e.t)} />
        })}
        {model.bubbles.map((b) => {
          const n = b.members.length
          const solo = b.key === LONERS
          const title = solo ? `Loners: ${n} ${n === 1 ? 'person' : 'people'} not in a group` : `Community ${b.key + 1}: ${n} people`
          const names = b.members.slice(0, 3).map((id) => short(nameOf(nodeById.get(id))))
          const lines = [...(solo ? ['Loners'] : []), ...names, ...(n > 3 ? [`+${n - 3}`] : [])]
          const top = b.y - (lines.length * LINE) / 2 + LINE * 0.75
          const isSel = b.key === sel
          return (
            <g
              key={b.key}
              className={`sg-bubble${isSel ? ' is-selected' : ''}`}
              style={{ color: solo ? 'var(--sg-c-none)' : communityColor(b.key, n) }}
              role="button"
              tabIndex={0}
              aria-pressed={isSel}
              aria-label={title}
              onClick={() => toggle(b.key)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(b.key) } }}
            >
              <title>{title}</title>
              <circle cx={b.x} cy={b.y} r={b.r} />
              {lines.map((t, j) => <text key={j} x={b.x} y={top + j * LINE} className="sg-label">{t}</text>)}
            </g>
          )
        })}
      </svg>
      {current ? (
        <section className="an-section sg-map-panel">
          <h4 className="an-h">{current.key === LONERS ? 'Loners' : `Community ${current.key + 1}`} · {current.members.length} {current.members.length === 1 ? 'person' : 'people'}</h4>
          <ul className="sg-members">
            {current.members.slice(0, 60).map((id) => {
              const n = nodeById.get(id)
              return (
                <li key={id}>
                  <button type="button" className="an-link" onClick={() => onSelect(id)}>{nameOf(n)}</button>
                  <span className="an-dim">@{n?.username}</span>
                </li>
              )
            })}
            {current.members.length > 60 && <li className="an-dim">and {current.members.length - 60} more</li>}
          </ul>
        </section>
      ) : (
        <p className="an-dim sg-map-note">Click a bubble to list its people. Bubble size = people in the group. Lines = links between groups; thicker = more links.</p>
      )}
    </div>
  )
}
