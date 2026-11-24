import type { ActivityDay } from '../../../adminApi'

/** 'YYYY-MM-DD' (UTC day) -> short label such as "Nov 3". */
export function fmtUtcDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** 'YYYY-MM-DD' (UTC day) -> long label for tooltips, such as "Mon, Nov 3". */
export function fmtUtcDayLong(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

export type MetricKey = 'messages' | 'signups' | 'flags' | 'activeUsers'

/** Sums a metric over `days` (the array is oldest first). */
export function sumDays(days: ActivityDay[], key: MetricKey, from: number, to: number): number {
  let total = 0
  for (let i = Math.max(0, from); i < Math.min(days.length, to); i++) total += days[i][key]
  return total
}

export interface Delta {
  /** Percent change, or null when the previous period is zero (no meaningful percent). */
  pct: number | null
  current: number
  previous: number
  direction: 'up' | 'down' | 'flat'
}

export function delta(current: number, previous: number): Delta {
  const pct = previous === 0 ? null : Math.round(((current - previous) / previous) * 100)
  const direction = current > previous ? 'up' : current < previous ? 'down' : 'flat'
  return { pct, current, previous, direction }
}

/** Text for a delta chip: "+12%", "−5%", "new" (from zero), or "no change". */
export function deltaText(d: Delta): string {
  if (d.direction === 'flat') return 'no change'
  if (d.pct === null) return d.current > 0 ? 'new' : 'no change'
  const sign = d.pct > 0 ? '+' : '−'
  return `${sign}${Math.abs(d.pct)}%`
}

export function deltaSr(d: Delta, period: string): string {
  if (d.direction === 'flat') return `no change ${period}`
  const verb = d.direction === 'up' ? 'up' : 'down'
  if (d.pct === null) return `${d.current} ${period}, previously none`
  return `${verb} ${Math.abs(d.pct)} percent ${period} (${d.previous} before, ${d.current} now)`
}

export function pct(fraction: number): string {
  return `${Math.round(fraction * 100)}%`
}
