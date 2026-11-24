import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react'

/**
 * Hand-rolled SVG charts for the admin console. No chart library.
 * Colours come from design tokens through CSS classes (see feat.css); the SVG is sized from the
 * measured container width so text stays at its real size on phones.
 */

export type ChartTone = 'accent' | 'online' | 'danger' | 'away' | 'muted'

export interface BarDatum {
  key: string
  /** Short axis label, for example "Nov 3". */
  label: string
  /** Long label for the tooltip and screen readers, for example "Mon, Nov 3". */
  longLabel: string
  value: number
}

/** Nice upper bound for the y axis: 1, 2 or 5 times a power of ten. */
export function niceMax(value: number): number {
  if (value <= 0) return 1
  const exp = Math.floor(Math.log10(value))
  const base = 10 ** exp
  for (const m of [1, 2, 5, 10]) {
    if (value <= m * base) return m * base
  }
  return 10 * base
}

function useElementWidth<T extends HTMLElement>(fallback: number): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWidth(Math.max(200, Math.floor(el.getBoundingClientRect().width)))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

interface BarChartProps {
  title: string
  data: BarDatum[]
  tone: ChartTone
  /** Unit word for values, e.g. "messages". */
  unit: string
  height?: number
}

/** Vertical bar chart with y gridlines, sparse x labels, keyboard-focusable bars, a hover/focus tooltip and a data table. */
export function BarChart({ title, data, tone, unit, height = 180 }: BarChartProps) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(320)
  const [active, setActive] = useState<number | null>(null)
  const titleId = useId()
  const descId = useId()

  const total = data.reduce((sum, d) => sum + d.value, 0)
  const peakIndex = data.reduce((best, d, i) => (d.value > (data[best]?.value ?? -1) ? i : best), 0)
  const peak = data[peakIndex]
  const max = niceMax(Math.max(0, ...data.map((d) => d.value)))
  const desc =
    data.length === 0
      ? 'No data.'
      : `Total ${total.toLocaleString()} ${unit} over ${data.length} days. Peak ${peak?.value.toLocaleString() ?? 0} on ${peak?.longLabel ?? ''}.`

  const left = 34
  const right = 6
  const top = 10
  const bottom = 24
  const innerW = Math.max(40, width - left - right)
  const innerH = height - top - bottom
  const n = Math.max(1, data.length)
  const band = innerW / n
  const barW = Math.max(3, band * 0.64)
  const maxLabels = Math.max(2, Math.floor(innerW / 48))
  const labelEvery = Math.max(1, Math.ceil(n / maxLabels))
  // Gridlines at 0 and the top; the middle one only when it is a whole number (no misleading rounded labels).
  const ticks = Number.isInteger(max / 2) ? [0, max / 2, max] : [0, max]

  const activeDatum = active !== null ? data[active] : null
  const tipLeft = active !== null ? left + active * band + band / 2 : 0
  const tipClamped = Math.min(Math.max(tipLeft, 56), width - 56)

  return (
    <div className="feat-chart" ref={wrapRef}>
      <svg
        className="feat-chart-svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-labelledby={`${titleId} ${descId}`}
        onMouseLeave={() => setActive(null)}
      >
        <title id={titleId}>{title}</title>
        <desc id={descId}>{desc}</desc>
        {ticks.map((t) => {
          const y = top + innerH - (t / max) * innerH
          return (
            <g key={t}>
              <line className="feat-chart-grid" x1={left} x2={width - right} y1={y} y2={y} />
              <text className="feat-chart-tick" x={left - 6} y={y + 4} textAnchor="end">
                {Math.round(t).toLocaleString()}
              </text>
            </g>
          )
        })}
        {data.map((d, i) => {
          const h = (d.value / max) * innerH
          const x = left + i * band + (band - barW) / 2
          const y = top + innerH - h
          // Thin the labels, but keep the last day and never place a label right beside it.
          const showLabel = i === n - 1 || (i % labelEvery === 0 && n - 1 - i >= labelEvery / 2)
          return (
            <g
              key={d.key}
              className="feat-chart-col"
              tabIndex={0}
              role="img"
              aria-label={`${d.longLabel}: ${d.value.toLocaleString()} ${unit}`}
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setActive(null)
              }}
            >
              <rect className="feat-chart-hit" x={left + i * band} y={top} width={band} height={innerH} />
              <rect
                className={`feat-chart-bar feat-tone-${tone}${active === i ? ' is-active' : ''}`}
                x={x}
                y={y}
                width={barW}
                height={Math.max(d.value > 0 ? 2 : 0, h)}
                rx={Math.min(4, barW / 2)}
              />
              {showLabel && (
                <text className="feat-chart-tick" x={left + i * band + band / 2} y={height - 6} textAnchor="middle">
                  {d.label}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {activeDatum && (
        <div
          className="feat-chart-tip"
          style={{ left: tipClamped, top: 4 } as CSSProperties}
          aria-hidden="true"
        >
          <strong>{activeDatum.value.toLocaleString()}</strong> {unit}
          <span className="feat-chart-tip-day">{activeDatum.longLabel}</span>
        </div>
      )}
      <details className="feat-chart-table">
        <summary>Show data as a table</summary>
        <table>
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr>
              <th scope="col">Day (UTC)</th>
              <th scope="col" className="num">
                {unit[0].toUpperCase() + unit.slice(1)}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key}>
                <td>{d.longLabel}</td>
                <td className="num">{d.value.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}

export interface HBarItem {
  key: string
  label: string
  value: number
  /** Optional secondary text under the label. */
  sub?: string
  tone?: ChartTone
}

/** Horizontal bars as plain HTML: each row states its label and value in text, so it reads well without the visuals. */
export function HBarList({ items, unit, emptyText }: { items: HBarItem[]; unit?: string; emptyText: string }) {
  if (items.length === 0) return <p className="muted-text">{emptyText}</p>
  const max = Math.max(1, ...items.map((i) => i.value))
  return (
    <ul className="feat-hbar-list">
      {items.map((item) => (
        <li key={item.key} className="feat-hbar-row">
          <div className="feat-hbar-head">
            <span className="feat-hbar-label">
              {item.label}
              {item.sub && <span className="feat-hbar-sub">{item.sub}</span>}
            </span>
            <span className="feat-hbar-value">
              {item.value.toLocaleString()}
              {unit ? ` ${unit}` : ''}
            </span>
          </div>
          <div className="feat-hbar-track" aria-hidden="true">
            <div
              className={`feat-hbar-fill feat-tone-${item.tone ?? 'accent'}`}
              style={{ width: `${(item.value / max) * 100}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}

/** A single stacked bar split into labelled segments, for part-of-whole comparisons. */
export function StackedBar({
  segments,
  label,
}: {
  segments: { key: string; label: string; value: number; tone: ChartTone }[]
  label: string
}) {
  const total = segments.reduce((s, x) => s + x.value, 0)
  return (
    <div className="feat-stack" role="img" aria-label={`${label}: ${segments.map((s) => `${s.value} ${s.label}`).join(', ')}`}>
      {total === 0 ? (
        <div className="feat-stack-empty">No decided flags yet</div>
      ) : (
        segments.map((s) =>
          s.value > 0 ? (
            <div
              key={s.key}
              className={`feat-stack-seg feat-tone-${s.tone}`}
              style={{ flexGrow: s.value }}
              title={`${s.label}: ${s.value}`}
            />
          ) : null,
        )
      )}
    </div>
  )
}
