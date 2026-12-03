import { useMemo, useState } from 'react'
import { Avatar } from '../../Avatar'
import { ToneGradients } from './GraphCanvas'
import type { GraphNode } from './types'

// Admin → Social graph → "Social map": one bubble per community (friend group) instead of one dot per person.
// Same data as the graph view (communities from graphAlgo.ts). The layout is a short deterministic force simulation
// over a golden-angle start, so it does not move between renders.

const PALETTE = 8
const LONERS = -1
const PAD = 30
const LABEL_DROP = 17
const MAX_CHIPS = 8
const CHIP_R = 10

/** Tone for a community: 'c0'..'c7' (--sg-c* in graph.css), or 'c-none' for people not in a group. */
export const communityTone = (c: number, size: number) => (size >= 2 && c < PALETTE ? `c${c}` : 'c-none')
/** Community colour (light / dark) from graph.css. People in a community of one are neutral grey. */
export const communityColor = (c: number, size: number) => `var(--sg-${communityTone(c, size)})`

const nameOf = (n: GraphNode | undefined) => n?.displayName || n?.username || 'Someone'
const chars = (s: string) => Array.from(s)
const short = (s: string, max = 14) => (chars(s).length > max ? `${chars(s).slice(0, max - 1).join('')}…` : s)
const initialsOf = (n: GraphNode | undefined) => {
  const letters = nameOf(n).trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => chars(w)[0] ?? '')
  return (letters.join('') || '?').toUpperCase()
}

/** Chip slots inside a bubble: one at the centre, otherwise evenly spaced on a ring starting at 12 o'clock. */
function chipPositions(slots: number): [number, number][] {
  if (slots <= 1) return [[0, 0]]
  const R = Math.max(22, 3.6 * slots)
  return Array.from({ length: slots }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / slots
    return [R * Math.cos(a), R * Math.sin(a)]
  })
}

interface Bubble { key: number; members: number[]; r: number; x: number; y: number; tone: string; color: string; name: string }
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
      const tone = g.key === LONERS ? 'c-none' : communityTone(g.key, 2)
      const top = g.members[0]
      return {
        key: g.key,
        members: g.members,
        r: 52 + 34 * Math.sqrt(g.members.length / maxSize),
        x: 62 * Math.sqrt(i) * Math.cos(i * 2.39996),
        y: 62 * Math.sqrt(i) * Math.sin(i * 2.39996),
        tone,
        color: `var(--sg-${tone})`,
        name: g.key === LONERS ? 'Loners' : `${short(nameOf(nodeById.get(top)))}’s group`,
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
    const minX = Math.min(...bubbles.map((b) => b.x - b.r)) - 70
    const minY = Math.min(...bubbles.map((b) => b.y - b.r)) - PAD
    const maxX = Math.max(...bubbles.map((b) => b.x + b.r)) + 70
    const maxY = Math.max(...bubbles.map((b) => b.y + b.r)) + LABEL_DROP + 14
    return { bubbles, edges, vb: `${minX} ${minY} ${maxX - minX} ${maxY - minY}` }
  }, [ids, links, community, communitySize, degree, nodeById])

  const current = model.bubbles.find((b) => b.key === sel)
  const toggle = (key: number) => setSel((s) => (s === key ? null : key))

  return (
    <div className="sg-map">
      <svg className="sg-map-svg" viewBox={model.vb} role="group" aria-label={`Social map: ${model.bubbles.length} groups`}>
        <defs>
          <ToneGradients prefix="sg-mfill" />
          {model.edges.map((e, i) => {
            const A = model.bubbles[e.a]
            const B = model.bubbles[e.b]
            return (
              <linearGradient key={i} id={`sg-map-br-${i}`} gradientUnits="userSpaceOnUse" x1={A.x} y1={A.y} x2={B.x} y2={B.y}>
                <stop offset="0" style={{ stopColor: `var(--sg-${A.tone})` }} />
                <stop offset="1" style={{ stopColor: `var(--sg-${B.tone})` }} />
              </linearGradient>
            )
          })}
        </defs>
        {/* Bridges: quadratic curves that stop at each bubble's rim; the stroke fades from one group's colour to the other's. */}
        {model.edges.map((e, i) => {
          const A = model.bubbles[e.a]
          const B = model.bubbles[e.b]
          const dx = B.x - A.x
          const dy = B.y - A.y
          const cx = (A.x + B.x) / 2 - dy * 0.16
          const cy = (A.y + B.y) / 2 + dx * 0.16
          const toward = (from: Bubble) => {
            const l = Math.hypot(cx - from.x, cy - from.y) || 1
            return [from.x + ((cx - from.x) / l) * from.r, from.y + ((cy - from.y) / l) * from.r]
          }
          const [sx, sy] = toward(A)
          const [ex, ey] = toward(B)
          return (
            <path
              key={`${e.a}-${e.b}`}
              d={`M${sx.toFixed(1)},${sy.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`}
              className="sg-bridge"
              stroke={`url(#sg-map-br-${i})`}
              strokeWidth={1.5 + 7 * Math.sqrt(e.t)}
            />
          )
        })}
        {model.bubbles.map((b) => {
          const n = b.members.length
          const solo = b.key === LONERS
          const title = solo ? `Loners: ${n} ${n === 1 ? 'person' : 'people'} not in a group` : `${b.name}: ${n} people`
          const isSel = b.key === sel
          const showN = n > MAX_CHIPS ? MAX_CHIPS - 1 : n
          const overflow = n - showN
          const pos = chipPositions(overflow > 0 ? showN + 1 : showN)
          return (
            <g
              key={b.key}
              className={`sg-bubble${isSel ? ' is-selected' : ''}`}
              style={{ color: b.color }}
              role="button"
              tabIndex={0}
              aria-pressed={isSel}
              aria-label={title}
              onClick={() => toggle(b.key)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(b.key) } }}
            >
              <title>{title}</title>
              <circle className="sg-disc" cx={b.x} cy={b.y} r={b.r} fill={`url(#sg-mfill-${b.tone})`} filter="url(#sg-mfill-shadow)" />
              {b.members.slice(0, showN).map((id, j) => {
                const [dx, dy] = pos[j]
                const p = nodeById.get(id)
                return (
                  <g key={id} transform={`translate(${(b.x + dx).toFixed(1)},${(b.y + dy).toFixed(1)})`}>
                    <circle className="sg-chip-dot" r={CHIP_R} />
                    <text className="sg-chip-t" dy="3.1">{initialsOf(p)}</text>
                    <title>{nameOf(p)}</title>
                  </g>
                )
              })}
              {overflow > 0 && (() => {
                const [dx, dy] = pos[showN]
                return (
                  <g transform={`translate(${(b.x + dx).toFixed(1)},${(b.y + dy).toFixed(1)})`}>
                    <circle className="sg-chip-dot sg-chip-more" r={CHIP_R} />
                    <text className="sg-chip-t" dy="3.1">+{overflow}</text>
                  </g>
                )
              })()}
              <g className="sg-count" transform={`translate(${(b.x + b.r * 0.7).toFixed(1)},${(b.y - b.r * 0.7).toFixed(1)})`}>
                <circle r={12} />
                <text dy="3.8" textAnchor="middle">{n}</text>
              </g>
              <text className="sg-label sg-bubble-name" x={b.x} y={b.y + b.r + LABEL_DROP} textAnchor="middle">{b.name}</text>
            </g>
          )
        })}
      </svg>
      {current ? (
        <section className="an-section sg-map-panel">
          <h4 className="an-h">{current.key === LONERS ? 'Loners' : current.name} · {current.members.length} {current.members.length === 1 ? 'person' : 'people'}</h4>
          <ul className="sg-chips">
            {current.members.slice(0, 60).map((id) => {
              const n = nodeById.get(id)
              return (
                <li key={id}>
                  <button type="button" className="sg-chip-btn" onClick={() => onSelect(id)}>
                    <Avatar name={nameOf(n)} color={n?.avatarColor ?? '#6366f1'} url={n?.avatarUrl ?? undefined} size={24} />
                    <span>{nameOf(n)}</span>
                  </button>
                </li>
              )
            })}
            {current.members.length > 60 && <li className="an-dim sg-chip-rest">and {current.members.length - 60} more</li>}
          </ul>
        </section>
      ) : (
        <p className="an-dim sg-map-note">Click a bubble to see its people. Size = people in the group. Curves = links between groups; thicker = more links.</p>
      )}
    </div>
  )
}
