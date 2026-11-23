function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export function isSameDay(a: number, b: number): boolean {
  return sameDay(new Date(a), new Date(b))
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** Sidebar timestamp: time today, "Yesterday", weekday within a week, otherwise a date. */
export function formatListTime(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  if (sameDay(d, now)) return formatTime(ts)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(d, yesterday)) return 'Yesterday'
  if (now.getTime() - ts < 7 * 86_400_000) return d.toLocaleDateString([], { weekday: 'short' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/** Date divider label between message groups. */
export function dayLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  if (sameDay(d, now)) return 'Today'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(d, yesterday)) return 'Yesterday'
  const opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString([], opts)
}

export function relativeLastSeen(ts: number | null): string {
  if (!ts) return 'Offline'
  const minutes = Math.round((Date.now() - ts) / 60_000)
  if (minutes < 1) return 'Last seen just now'
  if (minutes < 60) return `Last seen ${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `Last seen ${hours}h ago`
  return `Last seen ${formatListTime(ts)}`
}
