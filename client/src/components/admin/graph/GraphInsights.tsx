import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { changes, route, type Change, type PairEdge } from '../../../lib/graphAlgo'
import { nf } from '../analytics/charts'
import { communityColor } from './SocialMap'
import { EDGE_TYPES, fetchGraph, type GraphNode } from './types'

// What the graph says, in words: friend groups, the people who join them, who is getting closer or drifting apart, who is
// on their own, and how any two people are connected. Picking a row lights it up in the graph.

export interface Spot { ids: Set<number>; /** Only these pairs ("a-b", a < b) are lit; null = every link between the people. */ pairs: Set<string> | null; label: string }
export type InsightTab = 'groups' | 'connectors' | 'changes' | 'alone' | 'route'
const TABS: { key: InsightTab; label: string }[] = [
  { key: 'groups', label: 'Friend groups' }, { key: 'connectors', label: 'Connectors' }, { key: 'changes', label: 'Changes' },
  { key: 'alone', label: 'On their own' }, { key: 'route', label: 'Route' },
]
const nameOf = (n: GraphNode | undefined) => n?.displayName || n?.username || 'Someone'
const pairId = (a: number, b: number) => `${Math.min(a, b)}-${Math.max(a, b)}`
const listed = (names: string[], n = 3) => (names.length > n ? `${names.slice(0, n).join(', ')} and ${names.length - n} more` : names.join(', '))

export function GraphInsights({ tab, onTab, nodes, nodeById, pairs, community, communitySize, bridge, from, to, onFrom, onTo, spot, onSpot, onSelect }: {
  tab: InsightTab
  onTab: (t: InsightTab) => void
  nodes: GraphNode[]
  nodeById: Map<number, GraphNode>
  pairs: PairEdge[]
  community: Map<number, number>
  communitySize: Map<number, number>
  bridge: Map<number, { raw: number; normalized: number }>
  from: number | null
  to: number | null
  onFrom: (id: number | null) => void
  onTo: (id: number | null) => void
  spot: Spot | null
  onSpot: (s: Spot | null) => void
  onSelect: (id: number) => void
}) {
  const strength = useMemo(() => {
    const m = new Map<number, number>()
    for (const p of pairs) { m.set(p.a, (m.get(p.a) ?? 0) + p.weight); m.set(p.b, (m.get(p.b) ?? 0) + p.weight) }
    return m
  }, [pairs])
  const person = (id: number) => <button key={id} type="button" className="an-link" onClick={() => onSelect(id)}>{nameOf(nodeById.get(id))}</button>
  const light = (s: Spot) => onSpot(spot?.label === s.label ? null : s)
  const row = (key: string, s: Spot, main: ReactNode, sub: ReactNode, tone?: string) => (
    <li key={key}>
      <button type="button" className="sg-row" aria-pressed={spot?.label === s.label} data-testid="graph-insight" onClick={() => light(s)}>
        {tone && <i className="sg-swatch" style={{ background: tone }} aria-hidden="true" />}
        <span className="sg-row-main">{main}</span>
        <span className="sg-row-sub">{sub}</span>
      </button>
    </li>
  )

  const groups = useMemo(() => {
    const by = new Map<number, number[]>()
    for (const [id, c] of community) if ((communitySize.get(c) ?? 1) >= 2) by.set(c, [...(by.get(c) ?? []), id])
    return [...by].map(([c, ids]) => {
      const set = new Set(ids)
      const inside = pairs.filter((p) => set.has(p.a) && set.has(p.b))
      const out = pairs.filter((p) => set.has(p.a) !== set.has(p.b)).length
      const share = Math.round((inside.length / ((ids.length * (ids.length - 1)) / 2)) * 100)
      return { c, ids: ids.sort((a, b) => (strength.get(b) ?? 0) - (strength.get(a) ?? 0) || a - b), share, out }
    }).sort((a, b) => b.ids.length - a.ids.length || a.c - b.c)
  }, [community, communitySize, pairs, strength])

  // Connectors: the friend groups each person has direct links into.
  const connectors = useMemo(() => {
    const reach = new Map<number, Set<number>>()
    const note = (id: number, other: number) => {
      const c = community.get(other)
      if (c === undefined || (communitySize.get(c) ?? 1) < 2) return
      const s = reach.get(id) ?? new Set<number>()
      s.add(c); reach.set(id, s)
    }
    for (const p of pairs) { note(p.a, p.b); note(p.b, p.a) }
    return [...reach].filter(([, s]) => s.size >= 2).map(([id, s]) => ({ id, groups: s.size, share: bridge.get(id)?.normalized ?? 0 }))
      .filter((c) => c.share >= 0.01) // in one big shared group everybody touches every friend group; only real go-betweens count
      .sort((a, b) => b.share - a.share || b.groups - a.groups || a.id - b.id).slice(0, 12)
  }, [pairs, community, communitySize, bridge])

  const alone = useMemo(() => nodes.filter((n) => !strength.has(n.id) && !n.banned).sort((a, b) => b.messages - a.messages || nameOf(a).localeCompare(nameOf(b))), [nodes, strength])

  return (
    <section className="sg-insights" aria-label="What the graph shows" data-testid="graph-insights">
      <div className="an-seg sg-tabs" role="radiogroup" aria-label="Show">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="radio" aria-checked={tab === t.key} className={tab === t.key ? 'on' : ''} data-testid={`graph-insight-${t.key}`} onClick={() => { onTab(t.key); onSpot(null) }}>{t.label}</button>
        ))}
      </div>

      {tab === 'groups' && (groups.length ? (
        <>
          <p className="an-note">People who mostly interact with each other. Pick one to light it up.</p>
          <ul className="sg-rows">
            {groups.map((g) => row(`g${g.c}`, { ids: new Set(g.ids), pairs: null, label: `Group: ${listed(g.ids.map((id) => nameOf(nodeById.get(id))))}` },
              listed(g.ids.map((id) => nameOf(nodeById.get(id)))),
              <>{nf(g.ids.length)} people, {g.share}% of them linked directly, {g.out ? `${nf(g.out)} ${g.out === 1 ? 'link' : 'links'} to others` : 'no links to anyone else'}</>,
              communityColor(g.c, g.ids.length)))}
          </ul>
        </>
      ) : <p className="an-empty">No friend groups with these filters.</p>)}

      {tab === 'connectors' && (connectors.length ? (
        <>
          <p className="an-note">People with friends in more than one group. If they left, those groups might stop mixing.</p>
          <ul className="sg-rows">
            {connectors.map((c) => {
              const near = pairs.filter((p) => p.a === c.id || p.b === c.id)
              return row(`c${c.id}`, { ids: new Set(near.flatMap((p) => [p.a, p.b])), pairs: new Set(near.map((p) => pairId(p.a, p.b))), label: `Links of ${nameOf(nodeById.get(c.id))}` },
                nameOf(nodeById.get(c.id)), <>in touch with {nf(c.groups)} groups, on {Math.round(c.share * 100)}% of routes between others</>)
            })}
          </ul>
        </>
      ) : <p className="an-empty">Nobody links two friend groups with these filters.</p>)}

      {tab === 'changes' && <Changes nodeById={nodeById} row={row} />}

      {tab === 'alone' && (alone.length ? (
        <>
          <p className="an-note">No links at all with these filters. Those who post but get no reply come first; a hello may keep them around.</p>
          <ul className="sg-people">
            {alone.slice(0, 60).map((n) => <li key={n.id}>{person(n.id)}{n.messages > 0 && <span className="an-dim"> {nf(n.messages)} {n.messages === 1 ? 'message' : 'messages'}</span>}</li>)}
            {alone.length > 60 && <li className="an-dim">and {nf(alone.length - 60)} more</li>}
          </ul>
        </>
      ) : <p className="an-empty">Everyone has at least one link.</p>)}

      {tab === 'route' && <Route nodes={nodes} pairs={pairs} from={from} to={to} onFrom={onFrom} onTo={onTo} onSpot={onSpot} person={person} />}
    </section>
  )
}

/** Always the last 7 days against the 23 before, whatever window the graph shows. Loaded when opened (both are cached). */
function Changes({ nodeById, row }: { nodeById: Map<number, GraphNode>; row: (key: string, s: Spot, main: ReactNode, sub: ReactNode) => ReactNode }) {
  const [list, setList] = useState<{ closer: Change[]; apart: Change[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const f = { types: EDGE_TYPES, minWeight: 1, focus: null }
    Promise.all([fetchGraph('7d', false, f), fetchGraph('30d', false, f)])
      .then(([w, m]) => { if (live) setList(changes(w.edges, m.edges)) })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Could not compare the weeks') })
    return () => { live = false }
  }, [])
  if (error) return <div className="form-error" role="alert">{error}</div>
  if (!list) return <p className="an-dim" aria-busy="true">Comparing weeks…</p>
  const part = (title: string, items: Change[], none: string) => (
    <div className="sg-half">
      <h4 className="an-h">{title}</h4>
      {items.length ? (
        <ul className="sg-rows">
          {items.slice(0, 10).map((c) => {
            const names = `${nameOf(nodeById.get(c.a))} and ${nameOf(nodeById.get(c.b))}`
            return row(`${c.a}-${c.b}`, { ids: new Set([c.a, c.b]), pairs: new Set([pairId(c.a, c.b)]), label: names }, names, <>{nf(c.week)} this week, usually {nf(Math.round(c.usual))}</>)
          })}
        </ul>
      ) : <p className="an-empty">{none}</p>}
    </div>
  )
  return (
    <>
      <p className="an-note">Messages, replies, mentions and reactions between two people: the last 7 days against their weekly average over the 23 days before.</p>
      <div className="sg-halves">
        {part('Getting closer', list.closer, 'Nobody talks much more than usual.')}
        {part('Drifting apart', list.apart, 'Nobody has gone quiet on each other.')}
      </div>
    </>
  )
}

function Route({ nodes, pairs, from, to, onFrom, onTo, onSpot, person }: {
  nodes: GraphNode[]
  pairs: PairEdge[]
  from: number | null
  to: number | null
  onFrom: (id: number | null) => void
  onTo: (id: number | null) => void
  onSpot: (s: Spot | null) => void
  person: (id: number) => ReactNode
}) {
  const sorted = useMemo(() => [...nodes].sort((a, b) => nameOf(a).localeCompare(nameOf(b))), [nodes])
  const path = useMemo(() => (from != null && to != null && from !== to ? route(pairs, from, to) : null), [pairs, from, to])
  const weight = useMemo(() => new Map(pairs.map((p) => [pairId(p.a, p.b), p.weight])), [pairs])
  useEffect(() => {
    onSpot(path ? { ids: new Set(path), pairs: new Set(path.slice(1).map((id, i) => pairId(path[i], id))), label: 'Route' } : null)
  }, [path, onSpot])
  const pick = (label: string, value: number | null, set: (id: number | null) => void, id: string) => (
    <label className="an-field">
      <span>{label}</span>
      <select className="input" value={value ?? ''} data-testid={id} onChange={(e) => set(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Pick a person</option>
        {sorted.map((n) => <option key={n.id} value={n.id}>{nameOf(n)} (@{n.username})</option>)}
      </select>
    </label>
  )
  const steps = path ? path.length - 1 : 0
  return (
    <>
      <p className="an-note">How two people are connected: the fewest people in between, through the strongest links.</p>
      <div className="sg-controls">{pick('From', from, onFrom, 'graph-route-from')}{pick('To', to, onTo, 'graph-route-to')}</div>
      {from != null && to != null && (from === to ? <p className="an-empty">Pick two different people.</p> : !path ? (
        <p className="an-empty" data-testid="graph-route">Nothing connects them with these filters.</p>
      ) : (
        <div data-testid="graph-route" role="status">
          <p className="sg-route-sum">{steps === 1 ? 'They interact directly.' : `${steps - 1} ${steps === 2 ? 'person' : 'people'} in between.`}</p>
          <ol className="sg-route">
            {path.map((id, i) => <li key={id}>{person(id)}{i > 0 && <span className="an-dim"> strength {nf(weight.get(pairId(path[i - 1], id)) ?? 0)}</span>}</li>)}
          </ol>
        </div>
      ))}
    </>
  )
}
