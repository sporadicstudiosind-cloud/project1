import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Me } from '../../../types'
import { can } from '../access'
import { ApiError } from '../../../api'
import { Avatar } from '../../Avatar'
import { RoleBadge } from '../../RoleBadge'
import { openProfile } from '../../UserLink'
import { betweenness, combine, degrees, louvain, reciprocity, topThreshold, type Reciprocity } from '../../../lib/graphAlgo'
import { HeatmapChart, Tile, nf } from '../analytics/charts'
import { GraphCanvas, type CanvasHandle, type VEdge, type VNode } from './GraphCanvas'
import { GraphInsights, type InsightTab, type Spot } from './GraphInsights'
import { requestViewAs } from '../../../viewAs'
import { SocialMap, communityColor, communityTone } from './SocialMap'
import { EDGE_STYLE, EDGE_TYPES, fetchGraph, type EdgeType, type GraphData, type GraphEdge, type GraphNode, type GraphWindow } from './types'
import '../analytics/analytics.css'
import './graph.css'

// Admin → Overview → Social graph (view_user_graph). Who interacts with whom: shared groups, DMs, replies, @mentions
// and reactions, as counts only. Communities (Louvain), bridge scores (Brandes betweenness), hub scores (weighted
// degree) and reciprocity are computed here in the browser from the filtered links (client/src/lib/graphAlgo.ts).

const WINDOWS: { key: GraphWindow; label: string }[] = [
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: 'all', label: 'All time' },
]
type GraphView = 'graph' | 'map'
const VIEWS: { key: GraphView; label: string }[] = [{ key: 'graph', label: 'Graph' }, { key: 'map', label: 'Social map' }]
const VIEW_KEY = 'sg-view'
const readView = (): GraphView => { try { return localStorage.getItem(VIEW_KEY) === 'map' ? 'map' : 'graph' } catch { return 'graph' } }
const saveView = (v: GraphView) => { try { localStorage.setItem(VIEW_KEY, v) } catch { /* storage blocked: the choice lasts for this visit */ } }
const nameOf = (n: GraphNode | undefined) => n?.displayName || n?.username || 'Someone'
const pct = (v: number) => (v >= 0.1 ? `${Math.round(v * 100)}%` : v > 0 ? `${(v * 100).toFixed(1)}%` : '0%')

interface Scores {
  community: Map<number, number>
  communitySize: Map<number, number>
  degree: Map<number, { degree: number; weighted: number }>
  bridge: Map<number, { raw: number; normalized: number }>
  bridgeCut: number
  maxWeighted: number
  recip: Reciprocity[]
  hubRank: Map<number, number>
  bridgeRank: Map<number, number>
}

export function SocialGraphTab({ me, onOpenUser }: { me: Me; onOpenUser?: (id: number) => void }) {
  const [win, setWin] = useState<GraphWindow>('30d')
  const [data, setData] = useState<GraphData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [types, setTypes] = useState<Set<EdgeType>>(() => new Set(EDGE_TYPES))
  const [minWeight, setMinWeight] = useState(1)
  const [selected, setSelected] = useState<number | null>(null)
  const [onlyNeighbourhood, setOnlyNeighbourhood] = useState(false)
  const [showUnlinked, setShowUnlinked] = useState(false)
  const [showAllLinks, setShowAllLinks] = useState(false)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<GraphView>(readView)
  const chooseView = (v: GraphView) => { setView(v); saveView(v) }
  const [insight, setInsight] = useState<InsightTab>('groups')
  const [spot, setSpot] = useState<Spot | null>(null)
  const [from, setFrom] = useState<number | null>(null)
  const [to, setTo] = useState<number | null>(null)
  const light = useCallback((s: Spot | null) => { setSpot(s); if (!s) return
    setSelected(null); setView('graph')
    const stage = document.querySelector('.sg-stage')
    if (stage && stage.getBoundingClientRect().bottom < 240) stage.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [])
  const canvas = useRef<CanvasHandle>(null)
  const filtersRef = useRef({ types, minWeight, selected })
  useEffect(() => { filtersRef.current = { types, minWeight, selected } }, [types, minWeight, selected])

  const load = useCallback(async (w: GraphWindow, refresh: boolean) => {
    setLoading(true)
    setNotice(null)
    try {
      const f = filtersRef.current
      const d = await fetchGraph(w, refresh, { types: [...f.types], minWeight: f.minWeight, focus: f.selected })
      setData(d)
      setError(null)
    } catch (e) {
      if (refresh && e instanceof ApiError && e.status === 429) setNotice(e.message)
      else setError(e instanceof Error ? e.message : 'Could not load the graph')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load(win, false) }, [win, load])

  const nodeById = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data])
  const allIds = useMemo(() => (data?.nodes ?? []).map((n) => n.id).sort((a, b) => a - b), [data])

  // Links after the type toggles and the minimum weight.
  const filtered = useMemo(
    () => (data?.edges ?? []).filter((e) => types.has(e.type) && e.weight >= minWeight),
    [data, types, minWeight],
  )
  const pairs = useMemo(() => combine(filtered), [filtered])
  const maxEdgeWeight = useMemo(() => Math.max(1, ...(data?.edges ?? []).filter((e) => types.has(e.type)).map((e) => e.weight)), [data, types])

  // Every score is computed over the whole filtered graph, so focusing on one person does not change them.
  const scores = useMemo<Scores>(() => {
    const community = louvain(allIds, pairs)
    const communitySize = new Map<number, number>()
    for (const c of community.values()) communitySize.set(c, (communitySize.get(c) ?? 0) + 1)
    const degree = degrees(allIds, pairs)
    const bridge = betweenness(allIds, pairs)
    const rank = (m: Map<number, number>) => {
      const sorted = [...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0])
      return new Map(sorted.map(([id], i) => [id, i + 1]))
    }
    return {
      community,
      communitySize,
      degree,
      bridge,
      bridgeCut: topThreshold([...bridge.values()].map((b) => b.raw)),
      maxWeighted: Math.max(1, ...[...degree.values()].map((d) => d.weighted)),
      recip: reciprocity(filtered),
      hubRank: rank(new Map([...degree].map(([id, d]) => [id, d.weighted]))),
      bridgeRank: rank(new Map([...bridge].map(([id, b]) => [id, b.raw]))),
    }
  }, [allIds, pairs, filtered])

  // Who is drawn: linked people (or everyone), or only the selected person's neighbourhood.
  const visible = useMemo(() => {
    let ids: Set<number>
    if (onlyNeighbourhood && selected != null) {
      ids = new Set([selected])
      for (const p of pairs) {
        if (p.a === selected) ids.add(p.b)
        if (p.b === selected) ids.add(p.a)
      }
    } else if (showUnlinked) {
      ids = new Set(allIds)
    } else {
      ids = new Set(pairs.flatMap((p) => [p.a, p.b]))
      if (selected != null) ids.add(selected)
    }
    return ids
  }, [onlyNeighbourhood, selected, pairs, showUnlinked, allIds])

  const vnodes = useMemo<VNode[]>(() => allIds.filter((id) => visible.has(id)).map((id) => {
    const n = nodeById.get(id)!
    const c = scores.community.get(id) ?? 0
    const w = scores.degree.get(id)?.weighted ?? 0
    const size = scores.communitySize.get(c) ?? 1
    return {
      id,
      label: nameOf(n),
      r: 5 + 17 * Math.sqrt(w / scores.maxWeighted),
      tone: communityTone(c, size),
      ring: (scores.bridge.get(id)?.raw ?? 0) >= scores.bridgeCut,
      banned: n.banned,
      community: c,
    }
  }), [allIds, visible, nodeById, scores])

  // Declutter: unless "Show all links" is on, a link is drawn only if it is one of each person's 3 strongest pairs or
  // stronger than the median pair. Hidden links stay in the accessible tables.
  const drawnPairs = useMemo<Set<string> | null>(() => {
    if (showAllLinks) return null
    const vis = pairs.filter((p) => visible.has(p.a) && visible.has(p.b))
    const sorted = vis.map((p) => p.weight).sort((a, b) => a - b)
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
    const keep = new Set<string>()
    const byPerson = new Map<number, { k: string; w: number; other: number }[]>()
    for (const p of vis) {
      const k = `${p.a}-${p.b}`
      if (p.weight > median) keep.add(k)
      const ends: [number, number][] = [[p.a, p.b], [p.b, p.a]]
      for (const [me, other] of ends) {
        const list = byPerson.get(me)
        const item = { k, w: p.weight, other }
        if (list) list.push(item)
        else byPerson.set(me, [item])
      }
    }
    for (const list of byPerson.values()) {
      list.sort((x, y) => y.w - x.w || x.other - y.other).slice(0, 3).forEach((it) => keep.add(it.k))
    }
    return keep
  }, [pairs, visible, showAllLinks])
  const hiddenLinks = useMemo(() => (drawnPairs ? pairs.filter((p) => visible.has(p.a) && visible.has(p.b) && !drawnPairs.has(`${p.a}-${p.b}`)).length : 0), [pairs, visible, drawnPairs])

  const vedges = useMemo<VEdge[]>(() => {
    const maxW = Math.max(1, ...filtered.map((e) => e.weight))
    return filtered.filter((e) => visible.has(e.source) && visible.has(e.target)).map((e) => {
      const c = scores.community.get(e.source) ?? 0
      const lo = Math.min(e.source, e.target)
      const hi = Math.max(e.source, e.target)
      return {
        key: `${e.type}:${e.source}:${e.target}`,
        type: e.type,
        source: e.source,
        target: e.target,
        directed: e.directed,
        width: 0.6 + 2.4 * Math.sqrt(Math.log1p(e.weight) / Math.log1p(maxW)),
        color: communityColor(c, scores.communitySize.get(c) ?? 1),
        hidden: drawnPairs != null && !drawnPairs.has(`${lo}-${hi}`) && !spot?.pairs?.has(`${lo}-${hi}`),
        title: edgeTitle(e, nodeById),
      }
    })
  }, [filtered, visible, nodeById, scores, drawnPairs, spot])
  const simLinks = useMemo(() => pairs.filter((p) => visible.has(p.a) && visible.has(p.b)).map((p) => ({ a: p.a, b: p.b, weight: p.weight })), [pairs, visible])
  const visibleIds = useMemo(() => allIds.filter((id) => visible.has(id)), [allIds, visible])

  // Selecting someone filtered out of view (or gone after a reload) clears the selection.
  useEffect(() => { if (selected != null && data && !nodeById.has(selected)) setSelected(null) }, [selected, data, nodeById])

  const select = useCallback((id: number | null, centre = false) => {
    setSelected(id)
    if (id != null) setSpot(null)
    if (id != null && centre) requestAnimationFrame(() => canvas.current?.centreOn(id))
  }, [])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || !data) return []
    return data.nodes.filter((n) => n.displayName.toLowerCase().includes(q) || n.username.toLowerCase().includes(q)).slice(0, 8)
  }, [query, data])
  const pickMatch = (n: GraphNode) => {
    setQuery('')
    if (!visible.has(n.id) && !onlyNeighbourhood) setShowUnlinked(true)
    select(n.id, true)
  }

  // Summary tiles.
  const summary = useMemo(() => {
    const communities = [...scores.communitySize.values()].filter((s) => s >= 2).length
    const hubId = [...scores.hubRank].find(([, r]) => r === 1)?.[0]
    const bridgeId = [...scores.bridgeRank].find(([, r]) => r === 1)?.[0]
    const lopsided = scores.recip.find((r) => r.ab !== r.ba)
    return { communities, hubId, bridgeId, lopsided }
  }, [scores])

  if (error && !data) {
    return <div className="form-error" role="alert">{error}</div>
  }
  if (!data) return <div className="an-skel" aria-busy="true" aria-label="Loading the social graph" />

  const sel = selected != null ? nodeById.get(selected) : undefined
  const lop = summary.lopsided
  const lopFrom = lop ? (lop.ab >= lop.ba ? lop.a : lop.b) : null
  const lopTo = lop ? (lop.ab >= lop.ba ? lop.b : lop.a) : null
  const typeList = EDGE_TYPES.filter((t) => types.has(t))

  return (
    <div className="an sg" data-testid="admin-graph">
      <p className="an-note">
        Counts only: message contents are never shown. Every view of this page is recorded in the audit log.
      </p>

      <div className="an-tiles" data-testid="graph-summary">
        <Tile label="People" value={data.nodes.length} sub={`${nf(data.nodes.filter((n) => n.messages > 0).length)} posted in this window`} />
        <Tile label="Links" value={pairs.length} sub={`${nf(filtered.length)} by type`} />
        <Tile label="Communities found" value={summary.communities} sub="Groups of 2+ people who mostly interact with each other" />
        <Tile label="Most connected" value={summary.hubId != null ? nameOf(nodeById.get(summary.hubId)) : '—'} sub={summary.hubId != null ? `${nf(scores.degree.get(summary.hubId)!.degree)} people · strength ${nf(scores.degree.get(summary.hubId)!.weighted)}` : 'No links yet'} />
        <Tile label="Top bridge" value={summary.bridgeId != null ? nameOf(nodeById.get(summary.bridgeId)) : '—'} sub={summary.bridgeId != null ? `On ${pct(scores.bridge.get(summary.bridgeId)!.normalized)} of shortest paths` : 'Nobody links separate groups'} />
        <Tile label="Most one-sided pair" value={lop ? `${nameOf(nodeById.get(lopFrom!))} → ${nameOf(nodeById.get(lopTo!))}` : '—'} sub={lop ? `${nf(Math.max(lop.ab, lop.ba))} vs ${nf(Math.min(lop.ab, lop.ba))} back (replies, mentions, reactions)` : 'Every directed link is mutual'} />
      </div>

      <div className="sg-controls" role="group" aria-label="Graph controls">
        <div className="an-seg" role="radiogroup" aria-label="View">
          {VIEWS.map((v) => (
            <button key={v.key} type="button" role="radio" aria-checked={view === v.key} className={view === v.key ? 'on' : ''} data-testid={`graph-view-${v.key}`} onClick={() => chooseView(v.key)}>
              {v.label}
            </button>
          ))}
        </div>
        <div className="an-seg" role="radiogroup" aria-label="Time window">
          {WINDOWS.map((w) => (
            <button key={w.key} type="button" role="radio" aria-checked={win === w.key} className={win === w.key ? 'on' : ''} data-testid={`graph-window-${w.key}`} onClick={() => setWin(w.key)}>
              {w.label}
            </button>
          ))}
        </div>
        <fieldset className="sg-types">
          <legend className="sr-only">Link types</legend>
          {EDGE_TYPES.map((t) => (
            <label key={t} className={`sg-type${types.has(t) ? ' on' : ''}`} title={EDGE_STYLE[t].hint}>
              <input
                type="checkbox"
                checked={types.has(t)}
                data-testid={`graph-type-${t}`}
                onChange={(e) => setTypes((s) => { const n = new Set(s); if (e.target.checked) n.add(t); else n.delete(t); return n })}
              />
              <LineSample type={t} />
              <span>{EDGE_STYLE[t].label}</span>
            </label>
          ))}
        </fieldset>
        <label className="an-field sg-weight">
          <span>Minimum strength: {minWeight}</span>
          <input type="range" min={1} max={Math.min(50, maxEdgeWeight)} value={Math.min(minWeight, Math.min(50, maxEdgeWeight))} onChange={(e) => setMinWeight(Number(e.target.value))} data-testid="graph-min-weight" aria-valuetext={`Hide links weaker than ${minWeight}`} />
        </label>
      </div>

      <div className="sg-controls">
        <div className="sg-search">
          <label className="sr-only" htmlFor="sg-search">Find a person</label>
          <input
            id="sg-search"
            className="input"
            type="search"
            placeholder="Find a person…"
            value={query}
            autoComplete="off"
            data-testid="graph-search"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) { e.preventDefault(); pickMatch(matches[0]) } }}
            aria-controls="sg-search-results"
          />
          {matches.length > 0 && (
            <ul id="sg-search-results" className="sg-results" aria-label="Matching people">
              {matches.map((n) => (
                <li key={n.id}><button type="button" onClick={() => pickMatch(n)}>{nameOf(n)} <span className="an-dim">@{n.username}</span></button></li>
              ))}
            </ul>
          )}
        </div>
        <label className="sg-check">
          <input type="checkbox" checked={onlyNeighbourhood} disabled={selected == null} onChange={(e) => setOnlyNeighbourhood(e.target.checked)} data-testid="graph-neighbourhood" />
          Only {sel ? `${nameOf(sel)}’s` : 'the selected person’s'} neighbourhood
        </label>
        <label className="sg-check">
          <input type="checkbox" checked={showAllLinks} onChange={(e) => setShowAllLinks(e.target.checked)} data-testid="graph-show-all-links" />
          Show all links{hiddenLinks > 0 ? ` (${nf(hiddenLinks)} hidden)` : ''}
        </label>
        <label className="sg-check">
          <input type="checkbox" checked={showUnlinked} onChange={(e) => setShowUnlinked(e.target.checked)} />
          Show people with no links ({nf(allIds.length - new Set(pairs.flatMap((p) => [p.a, p.b])).size)})
        </label>
        <div className="sg-zoom" role="group" aria-label="Zoom">
          <button type="button" className="btn small ghost" onClick={() => canvas.current?.zoomBy(1.25)} aria-label="Zoom in">+</button>
          <button type="button" className="btn small ghost" onClick={() => canvas.current?.zoomBy(0.8)} aria-label="Zoom out">−</button>
          <button type="button" className="btn small ghost" onClick={() => canvas.current?.fit()}>Fit</button>
        </div>
        <button type="button" className="btn small" onClick={() => void load(win, true)} disabled={loading} data-testid="graph-refresh">
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      <p className="an-dim sg-status" role="status">
        {notice ?? (
          <>
            {data.cached ? 'Cached' : 'Computed'} {new Date(data.generatedAt).toLocaleTimeString()} · refreshes every {Math.round(data.cacheSeconds / 60)} minutes
            {data.truncated && <> · <strong>{data.truncated.reason}</strong> ({nf(data.truncated.kept)} of {nf(data.truncated.total)})</>}
          </>
        )}
      </p>

      <div className={`sg-main${sel ? ' has-panel' : ''}`}>
        <div className="sg-stage">
          {vnodes.length === 0 ? (
            <p className="an-empty sg-empty">No links match these filters. Try a longer time window, more link types or a lower minimum strength.</p>
          ) : view === 'map' ? (
            <SocialMap
              ids={visibleIds}
              links={simLinks}
              community={scores.community}
              communitySize={scores.communitySize}
              degree={scores.degree}
              nodeById={nodeById}
              onSelect={(id) => select(id)}
            />
          ) : (
            <GraphCanvas
              ref={canvas}
              nodes={vnodes}
              edges={vedges}
              links={simLinks}
              selected={selected}
              onSelect={(id) => select(id)}
              spot={spot}
              label={`Social graph: ${vnodes.length} people, ${vedges.length} links. Use the arrow keys to step through people.`}
            />
          )}
          {view === 'graph' && <Legend types={typeList} />}
        </div>
        {sel && (
          <PersonPanel
            key={sel.id}
            me={me}
            node={sel}
            nodeById={nodeById}
            edges={filtered}
            scores={scores}
            types={typeList}
            window={WINDOWS.find((w) => w.key === win)!}
            onSelect={(id) => select(id, true)}
            onClose={() => setSelected(null)}
            onOpenUser={onOpenUser}
            onRoute={() => { setInsight('route'); setFrom(sel.id); setTo(null); requestAnimationFrame(() => document.querySelector('.sg-insights')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })) }}
          />
        )}
      </div>

      <GraphInsights
        tab={insight} onTab={setInsight} nodes={data.nodes} nodeById={nodeById} pairs={pairs}
        community={scores.community} communitySize={scores.communitySize} bridge={scores.bridge}
        from={from} to={to} onFrom={setFrom} onTo={setTo} spot={spot} onSpot={light}
        onSelect={(id) => { if (!visible.has(id)) setShowUnlinked(true); select(id, true) }}
      />

      <GraphTables nodes={data.nodes.filter((n) => visible.has(n.id))} edges={vedges} filtered={filtered} nodeById={nodeById} scores={scores} />
    </div>
  )
}

function edgeTitle(e: GraphEdge, byId: Map<number, GraphNode>): string {
  const a = nameOf(byId.get(e.source))
  const b = nameOf(byId.get(e.target))
  switch (e.type) {
    case 'group': return `${a} & ${b}: ${e.weight} shared group${e.weight === 1 ? '' : 's'}`
    case 'dm': return `${a} & ${b}: DM, ${e.messages ?? e.weight} message${(e.messages ?? e.weight) === 1 ? '' : 's'}`
    case 'reply': return `${a} → ${b}: ${e.weight} repl${e.weight === 1 ? 'y' : 'ies'}`
    case 'mention': return `${a} → ${b}: ${e.weight} mention${e.weight === 1 ? '' : 's'}`
    case 'reaction': return `${a} → ${b}: ${e.weight} reaction${e.weight === 1 ? '' : 's'}`
  }
}

/** Link-type sample: the dash pattern is the type (colour is the community), so the sample is neutral. */
function LineSample({ type }: { type: EdgeType }) {
  const s = EDGE_STYLE[type]
  return (
    <svg className="sg-sample" width="34" height="12" viewBox="0 0 34 12" aria-hidden="true">
      <line x1="2" y1="6" x2={s.directed ? 25 : 32} y2="6" className="sg-edge sg-sample-line" strokeWidth="2" strokeDasharray={s.dash || undefined} />
      {s.directed && <path d="M24,1.5 L33,6 L24,10.5 z" className="sg-arrow" />}
    </svg>
  )
}

function Legend({ types }: { types: EdgeType[] }) {
  return (
    <div className="sg-legend" aria-label="Legend">
      {types.map((t) => (
        <span key={t} className="sg-legend-item"><LineSample type={t} /> {EDGE_STYLE[t].label}{EDGE_STYLE[t].directed ? ' (arrow = direction)' : ''}</span>
      ))}
      <span className="sg-legend-item"><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" className="sg-legend-dot" /></svg> Size = hub score</span>
      <span className="sg-legend-item"><svg width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="5" className="sg-legend-dot" /><circle cx="10" cy="10" r="8.5" className="sg-ring" /></svg> Ring = top 10% bridge</span>
      <span className="sg-legend-item"><i className="sg-legend-swatch" aria-hidden="true" /> Colour = community</span>
    </div>
  )
}

interface LinkRow { id: number; out: number; in: number; total: number }

function PersonPanel({ me, node, nodeById, edges, scores, types, window: w, onSelect, onClose, onOpenUser, onRoute }: {
  me: Me
  node: GraphNode
  nodeById: Map<number, GraphNode>
  edges: GraphEdge[]
  scores: Scores
  types: EdgeType[]
  window: { key: GraphWindow; label: string }
  onSelect: (id: number) => void
  onClose: () => void
  onOpenUser?: (id: number) => void
  onRoute: () => void
}) {
  const id = node.id
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  const perType = useMemo(() => types.map((t) => {
    const rows = new Map<number, LinkRow>()
    for (const e of edges) {
      if (e.type !== t || (e.source !== id && e.target !== id)) continue
      const other = e.source === id ? e.target : e.source
      const r = rows.get(other) ?? { id: other, out: 0, in: 0, total: 0 }
      if (!e.directed) r.total += e.weight
      else if (e.source === id) { r.out += e.weight; r.total += e.weight } else { r.in += e.weight; r.total += e.weight }
      rows.set(other, r)
    }
    return { type: t, rows: [...rows.values()].sort((a, b) => b.total - a.total || a.id - b.id).slice(0, 5) }
  }), [types, edges, id])
  const closest = useMemo(() => combine(edges.filter((e) => e.source === id || e.target === id)).sort((a, b) => b.weight - a.weight).slice(0, 5)
    .map((p) => ({ id: p.a === id ? p.b : p.a, w: p.weight })), [edges, id])
  const watch = me.role === 'owner' || (can(me, 'view_conversations') && can(me, 'spectate_conversations'))
  const c = scores.community.get(id) ?? 0
  const size = scores.communitySize.get(c) ?? 1
  const members = [...scores.community].filter(([uid, cc]) => cc === c && uid !== id).map(([uid]) => nodeById.get(uid)!).filter(Boolean)
    .sort((a, b) => (scores.degree.get(b.id)?.weighted ?? 0) - (scores.degree.get(a.id)?.weighted ?? 0))
  const deg = scores.degree.get(id) ?? { degree: 0, weighted: 0 }
  const br = scores.bridge.get(id) ?? { raw: 0, normalized: 0 }
  const hubRank = scores.hubRank.get(id)
  const bridgeRank = scores.bridgeRank.get(id)
  const people = nodeById.size
  const openBtn = useRef<HTMLButtonElement>(null)

  return (
    <aside className="sg-panel" aria-labelledby="sg-panel-title" data-testid="graph-panel">
      <div className="sg-panel-head">
        <Avatar name={nameOf(node)} color={node.avatarColor ?? '#6366f1'} url={node.avatarUrl ?? undefined} size={44} />
        <div className="sg-panel-id">
          <h3 id="sg-panel-title" ref={heading} tabIndex={-1} className="an-title">{nameOf(node)}</h3>
          <span className="an-dim">@{node.username}</span>
          <div className="sg-badges">
            <RoleBadge role={node.role} />
            {node.customRoles.map((r) => <span key={r.id} className="an-chip" style={{ borderColor: r.color ?? undefined }}>{r.symbol} {r.name}</span>)}
            {node.banned && <span className="an-chip sg-chip-bad">Banned</span>}
            {node.suspended && <span className="an-chip sg-chip-warn">Suspended</span>}
          </div>
        </div>
        <button type="button" className="btn small ghost sg-panel-close" onClick={onClose} aria-label="Close details">✕</button>
      </div>
      <div className="sg-panel-actions">
        <button ref={openBtn} type="button" className="btn small" data-testid="graph-open-profile" onClick={() => openProfile(id, openBtn.current!)}>Open profile</button>
        {onOpenUser && <button type="button" className="btn small ghost" data-testid="graph-open-admin" onClick={() => onOpenUser(id)}>Open in admin console</button>}
        {watch && document.querySelector('.nx-root') && <button type="button" className="btn small ghost" data-testid="graph-watch" onClick={() => window.dispatchEvent(new CustomEvent('sillychat:watch-picker', { detail: { id, username: node.username, name: nameOf(node) } }))}>Watch their chats</button>}
        {watch && id !== me.id && <button type="button" className="btn small ghost" onClick={() => requestViewAs(id)}>View as them</button>}
        <button type="button" className="btn small ghost" data-testid="graph-find-route" onClick={onRoute}>Route to someone</button>
      </div>

      <div className="sg-scores">
        <div className="sg-score">
          <span className="sg-score-v">{Math.round((deg.weighted / scores.maxWeighted) * 100)}</span>
          <span className="sg-score-l">Hub score</span>
          <p className="an-note">
            Linked to {nf(deg.degree)} {deg.degree === 1 ? 'person' : 'people'}, total link strength {nf(deg.weighted)}
            {hubRank ? ` (#${hubRank} of ${people})` : ''}. 100 is the most connected person; higher means they interact with more people, more often.
          </p>
        </div>
        <div className="sg-score">
          <span className="sg-score-v">{pct(br.normalized)}</span>
          <span className="sg-score-l">Bridge score{br.raw >= scores.bridgeCut ? ' · top 10%' : ''}</span>
          <p className="an-note">
            Share of the shortest paths between other people that pass through them{bridgeRank ? ` (#${bridgeRank})` : ''}. High means they connect people or groups who otherwise rarely interact.
          </p>
        </div>
      </div>

      {closest.length > 0 && (
        <section className="an-section">
          <h4 className="an-h">Closest people</h4>
          <ul className="sg-close">
            {closest.map((p) => (
              <li key={p.id}>
                <button type="button" className="an-link" onClick={() => onSelect(p.id)}>{nameOf(nodeById.get(p.id))}</button>
                <span aria-hidden="true"><i style={{ width: `${(p.w / closest[0].w) * 100}%` }} /></span>
                <span className="an-dim">{nf(p.w)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="an-section">
        <h4 className="an-h">By type</h4>
        {perType.every((p) => !p.rows.length) && <p className="an-empty">No links with the current filters.</p>}
        {perType.filter((p) => p.rows.length).map((p) => (
          <div key={p.type} className="sg-links">
            <div className="sg-links-h"><LineSample type={p.type} /> {EDGE_STYLE[p.type].label}</div>
            <ul>
              {p.rows.map((r) => {
                const other = nodeById.get(r.id)
                return (
                  <li key={r.id}>
                    <button type="button" className="an-link" onClick={() => onSelect(r.id)}>{nameOf(other)}</button>
                    {EDGE_STYLE[p.type].directed ? (
                      <span className="sg-recip" aria-label={`${nameOf(node)} to ${nameOf(other)}: ${r.out}; ${nameOf(other)} to ${nameOf(node)}: ${r.in}`}>
                        <span title={`${nameOf(node)} → ${nameOf(other)}`}>{nf(r.out)} out</span>
                        <span title={`${nameOf(other)} → ${nameOf(node)}`}>{nf(r.in)} in</span>
                        <i className="sg-recip-bar" aria-hidden="true"><b style={{ width: `${(r.out / Math.max(1, r.out + r.in)) * 100}%` }} /></i>
                      </span>
                    ) : (
                      <span className="an-dim">{nf(r.total)} {r.total === 1 ? EDGE_STYLE[p.type].plural.replace(/s$/, '') : EDGE_STYLE[p.type].plural}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </section>

      <section className="an-section">
        <h4 className="an-h">Community{size >= 2 ? ` · ${size} people` : ''}</h4>
        {size < 2 ? (
          <p className="an-empty">Not part of a community with the current filters.</p>
        ) : (
          <ul className="sg-members">
            {members.slice(0, 30).map((m) => (
              <li key={m.id}>
                <i className="sg-swatch" style={{ background: communityColor(c, size) }} aria-hidden="true" />
                <button type="button" className="an-link" onClick={() => onSelect(m.id)}>{nameOf(m)}</button>
              </li>
            ))}
            {members.length > 30 && <li className="an-dim">and {members.length - 30} more</li>}
          </ul>
        )}
      </section>

      <section className="an-section">
        {node.heatmap ? (
          <HeatmapChart title={`When ${nameOf(node)} posts`} cells={node.heatmap} days={w.key === 'all' ? 0 : Number(w.key.replace('d', ''))} caption={`UTC · ${w.key === 'all' ? 'all time' : `last ${w.label}`} · ${nf(node.messages)} messages`} />
        ) : (
          <p className="an-empty">No messages in this window.</p>
        )}
      </section>
      {me.role !== 'owner' && <p className="an-note">Your view is the same as the owner’s.</p>}
    </aside>
  )
}

function GraphTables({ nodes, edges, filtered, nodeById, scores }: {
  nodes: GraphNode[]
  edges: VEdge[]
  filtered: GraphEdge[]
  nodeById: Map<number, GraphNode>
  scores: Scores
}) {
  const byKey = new Map(filtered.map((e) => [`${e.type}:${e.source}:${e.target}`, e]))
  return (
    <div className="sr-only">
      <table>
        <caption>People in the graph</caption>
        <thead><tr><th scope="col">Person</th><th scope="col">Community</th><th scope="col">People linked</th><th scope="col">Link strength (hub)</th><th scope="col">Bridge score</th><th scope="col">Messages in window</th></tr></thead>
        <tbody>
          {nodes.map((n) => (
            <tr key={n.id}>
              <th scope="row">{nameOf(n)}{n.banned ? ' (banned)' : ''}</th>
              <td>{(scores.communitySize.get(scores.community.get(n.id) ?? -1) ?? 1) >= 2 ? `Community ${(scores.community.get(n.id) ?? 0) + 1}` : 'None'}</td>
              <td>{scores.degree.get(n.id)?.degree ?? 0}</td>
              <td>{scores.degree.get(n.id)?.weighted ?? 0}</td>
              <td>{pct(scores.bridge.get(n.id)?.normalized ?? 0)}</td>
              <td>{n.messages}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <caption>Links in the graph</caption>
        <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Type</th><th scope="col">Count</th></tr></thead>
        <tbody>
          {edges.map((e) => (
            <tr key={e.key}>
              <td>{nameOf(nodeById.get(e.source))}</td>
              <td>{nameOf(nodeById.get(e.target))}{e.directed ? '' : ' (both ways)'}</td>
              <td>{EDGE_STYLE[e.type].label}</td>
              <td>{byKey.get(e.key)?.weight ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
