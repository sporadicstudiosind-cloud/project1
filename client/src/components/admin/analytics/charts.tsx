import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

/** Shared chart primitives for the owner analytics: one series per chart, single hue (--accent-solid), accessible. */

export const nf = (n: number) => n.toLocaleString()
export function fmtBytes(n: number | null): string {
  if (n == null) return 'n/a'
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++ }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`
}
const shortDay = (iso: string) => iso.slice(5)
export const longDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

export function Tile({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div className="an-tile">
      <span className={`an-tile-value${typeof value === 'string' ? ' is-text' : ''}`}>{typeof value === 'number' ? nf(value) : value}</span>
      <span className="an-tile-label">{label}</span>
      {sub && <span className="an-tile-sub">{sub}</span>}
    </div>
  )
}

/**
 * Hover/focus tooltip for a chart. `cursor` is the active mark's index; marks carry data-i. The tip is positioned from
 * the active mark's box and clamped inside the chart wrapper (flips below the mark when there is no room above).
 */
function useTip(wrap: React.RefObject<HTMLDivElement | null>, cursor: number | null) {
  const tip = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const w = wrap.current
    const t = tip.current
    if (cursor == null || !w || !t) { setPos(null); return }
    const mark = w.querySelector<HTMLElement>(`[data-i="${cursor}"]`)
    if (!mark) { setPos(null); return }
    const wr = w.getBoundingClientRect()
    const mr = mark.getBoundingClientRect()
    const tw = t.offsetWidth
    const th = t.offsetHeight
    const left = Math.max(0, Math.min(wr.width - tw, mr.left - wr.left + mr.width / 2 - tw / 2))
    // The wrappers reserve a band above the marks for the tip, so it never covers the axis or the next chart.
    setPos({ left, top: Math.max(0, mr.top - wr.top - th - 4) })
  }, [cursor, wrap])
  return { tip, pos }
}

function Frame({ title, caption, children, legend }: { title: string; caption?: string; children: ReactNode; legend?: ReactNode }) {
  return (
    <figure className="an-chart">
      <figcaption className="an-chart-head">
        <span className="an-chart-title">{title}</span>
        {caption && <span className="an-chart-cap">{caption}</span>}
      </figcaption>
      {children}
      {legend}
    </figure>
  )
}

export interface BarDatum { label: string; short: string; value: number }
export function daysToBars(days: { date: string; count: number }[]): BarDatum[] {
  return days.map((d) => ({ label: longDay(d.date), short: shortDay(d.date), value: d.count }))
}
export function hoursToBars(h: number[]): BarDatum[] {
  return h.map((v, i) => ({ label: `${String(i).padStart(2, '0')}:00 UTC`, short: String(i).padStart(2, '0'), value: v }))
}

/** Thin bars with 4px rounded data-ends on the baseline, 2px gaps, one hue. */
export function BarChart({ title, caption, data, unit, height = 96, ticks: tickIdx }: { title: string; caption?: string; data: BarDatum[]; unit: string; height?: number; ticks?: number[] }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState<number | null>(null)
  const { tip, pos } = useTip(wrap, cursor)
  const max = Math.max(1, ...data.map((d) => d.value))
  const n = data.length
  const ticks = tickIdx ?? (n <= 7 ? data.map((_, i) => i) : [0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1])
  const onKey = (e: KeyboardEvent) => {
    const c = cursor ?? 0
    const next = e.key === 'ArrowRight' ? Math.min(n - 1, c + 1) : e.key === 'ArrowLeft' ? Math.max(0, c - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null
    if (next == null) return
    e.preventDefault()
    setCursor(next)
  }
  const d = cursor != null ? data[cursor] : null
  const total = data.reduce((a, b) => a + b.value, 0)
  return (
    <Frame title={title} caption={caption ?? `${nf(total)} total · peak ${nf(max)}`}>
      <div
        className="an-bars-wrap"
        ref={wrap}
        tabIndex={0}
        role="group"
        aria-label={`${title}. Use the left and right arrow keys to inspect values.`}
        onKeyDown={onKey}
        onFocus={() => setCursor((c) => c ?? 0)}
        onBlur={() => setCursor(null)}
        onPointerLeave={() => setCursor(null)}
      >
        <div className="an-bars" style={{ height }}>
          {data.map((b, i) => (
            <div key={i} className={`an-col${cursor === i ? ' is-active' : ''}`} data-i={i} onPointerEnter={() => setCursor(i)}>
              {b.value > 0 && <span className="an-bar" style={{ height: `${Math.max(3, (b.value / max) * 100)}%` }} />}
            </div>
          ))}
        </div>
        <div className="an-xaxis" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} style={{ left: `${((t + 0.5) / n) * 100}%` }}>{data[t].short}</span>
          ))}
        </div>
        <div ref={tip} className="an-tip" role="status" style={{ visibility: d && pos ? 'visible' : 'hidden', left: pos?.left ?? 0, top: pos?.top ?? 0 }}>
          {d && (<><strong>{nf(d.value)}</strong> {unit}{d.value === 1 ? '' : 's'} · {d.label}</>)}
        </div>
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead><tr><th scope="col">Period</th><th scope="col">{unit}s</th></tr></thead>
        <tbody>{data.map((b, i) => <tr key={i}><th scope="row">{b.label}</th><td>{b.value}</td></tr>)}</tbody>
      </table>
    </Frame>
  )
}

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0] // Monday first; the API is Sunday-first
const LEVELS = [0, 16, 34, 54, 76, 98]
const levelOf = (v: number, max: number) => (v <= 0 ? 0 : Math.min(5, Math.max(1, Math.ceil((v / max) * 5))))
const cellColor = (lvl: number) => (lvl === 0 ? 'var(--surface-inset)' : `color-mix(in srgb, var(--accent-solid) ${LEVELS[lvl]}%, var(--surface))`)

/** Weekday x hour (UTC) heatmap: single-hue sequential scale, roving keyboard cursor, legend and a hidden table. */
export function HeatmapChart({ title, cells, days, unit = 'message', caption }: { title: string; cells: number[][]; days: number; unit?: string; caption?: string }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState<number | null>(null)
  const { tip, pos } = useTip(wrap, cursor)
  const max = Math.max(0, ...cells.flat())
  const total = cells.flat().reduce((a, b) => a + b, 0)
  const at = (i: number) => ({ wd: ROW_ORDER[Math.floor(i / 24)], hr: i % 24 })
  const valueAt = (i: number) => { const p = at(i); return cells[p.wd]?.[p.hr] ?? 0 }
  const onKey = (e: KeyboardEvent) => {
    const c = cursor ?? 0
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? 24 : e.key === 'ArrowUp' ? -24 : 0
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? 167 : step ? Math.max(0, Math.min(167, c + step)) : null
    if (next == null) return
    e.preventDefault()
    setCursor(next)
  }
  const p = cursor != null ? at(cursor) : null
  return (
    <Frame
      title={title}
      caption={caption ?? `UTC · last ${days} days · ${nf(total)} total`}
      legend={
        <div className="an-legend" aria-hidden="true">
          <span>Low</span>
          {[1, 2, 3, 4, 5].map((l) => <i key={l} style={{ background: cellColor(l) }} />)}
          <span>High</span>
        </div>
      }
    >
      <div
        className="an-heat-wrap"
        ref={wrap}
        tabIndex={0}
        role="group"
        aria-label={`${title}, UTC. Use the arrow keys to inspect cells.`}
        onKeyDown={onKey}
        onFocus={() => setCursor((c) => c ?? 0)}
        onBlur={() => setCursor(null)}
        onPointerLeave={() => setCursor(null)}
      >
        <div className="an-heat">
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="an-heat-h" aria-hidden="true">{h % 6 === 0 ? String(h).padStart(2, '0') : ''}</span>
          ))}
          {ROW_ORDER.map((wd, row) => (
            <div key={wd} className="an-heat-row">
              <span className="an-heat-d" aria-hidden="true">{WEEK[wd]}</span>
              {Array.from({ length: 24 }, (_, h) => {
                const i = row * 24 + h
                const v = cells[wd]?.[h] ?? 0
                return <span key={h} className={`an-cell${cursor === i ? ' is-active' : ''}`} data-i={i} style={{ background: cellColor(levelOf(v, max)) }} onPointerEnter={() => setCursor(i)} />
              })}
            </div>
          ))}
        </div>
        <div ref={tip} className="an-tip" role="status" style={{ visibility: p && pos ? 'visible' : 'hidden', left: pos?.left ?? 0, top: pos?.top ?? 0 }}>
          {p && cursor != null && (<><strong>{nf(valueAt(cursor))}</strong> {unit}{valueAt(cursor) === 1 ? '' : 's'} · {WEEK[p.wd]} {String(p.hr).padStart(2, '0')}:00 UTC</>)}
        </div>
      </div>
      <table className="sr-only">
        <caption>{title} (UTC)</caption>
        <thead><tr><th scope="col">Day</th>{Array.from({ length: 24 }, (_, h) => <th key={h} scope="col">{h}:00</th>)}</tr></thead>
        <tbody>{ROW_ORDER.map((wd) => <tr key={wd}><th scope="row">{WEEK[wd]}</th>{Array.from({ length: 24 }, (_, h) => <td key={h}>{cells[wd]?.[h] ?? 0}</td>)}</tr>)}</tbody>
      </table>
    </Frame>
  )
}

export interface HRow { key: string; label: string; value: number; note?: string }
/** Horizontal bars for a short ranked set (categories, sources, providers). */
export function HBars({ title, rows, unit, caption }: { title: string; rows: HRow[]; unit: string; caption?: string }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState<number | null>(null)
  const { tip, pos } = useTip(wrap, cursor)
  const max = Math.max(1, ...rows.map((r) => r.value))
  const onKey = (e: KeyboardEvent) => {
    const c = cursor ?? 0
    const next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, c + 1) : e.key === 'ArrowUp' ? Math.max(0, c - 1) : null
    if (next == null) return
    e.preventDefault()
    setCursor(next)
  }
  const r = cursor != null ? rows[cursor] : null
  return (
    <Frame title={title} caption={caption}>
      {rows.length === 0 ? (
        <p className="an-empty">Nothing to show for this period.</p>
      ) : (
        <div className="an-hbars" ref={wrap} tabIndex={0} role="group" aria-label={`${title}. Use the up and down arrow keys to inspect values.`}
          onKeyDown={onKey} onFocus={() => setCursor((c) => c ?? 0)} onBlur={() => setCursor(null)} onPointerLeave={() => setCursor(null)}>
          {rows.map((x, i) => (
            <div key={x.key} className={`an-hrow${cursor === i ? ' is-active' : ''}`} data-i={i} onPointerEnter={() => setCursor(i)}>
              <span className="an-hlabel">{x.label}</span>
              <span className="an-htrack"><span className="an-hfill" style={{ width: `${x.value > 0 ? Math.max(2, (x.value / max) * 100) : 0}%` }} /></span>
              <span className="an-hval">{nf(x.value)}</span>
            </div>
          ))}
          <div ref={tip} className="an-tip" role="status" style={{ visibility: r && pos ? 'visible' : 'hidden', left: pos?.left ?? 0, top: pos?.top ?? 0 }}>
            {r && (<><strong>{nf(r.value)}</strong> {unit}{r.value === 1 ? '' : 's'} · {r.label}{r.note ? ` · ${r.note}` : ''}</>)}
          </div>
        </div>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead><tr><th scope="col">Item</th><th scope="col">{unit}s</th></tr></thead>
        <tbody>{rows.map((x) => <tr key={x.key}><th scope="row">{x.label}</th><td>{x.value}</td></tr>)}</tbody>
      </table>
    </Frame>
  )
}
