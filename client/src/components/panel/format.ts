/** Short date for list rows: time today, otherwise month and day (year when it differs). */
export function shortDate(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const sameYear = d.getFullYear() === now.getFullYear()
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Merges two lists of items by a key, keeping the first occurrence and the given order of `a` then `b`. */
export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const k = key(item)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(item)
  }
  return out
}

/** Only web links are rendered as anchors. */
export function isWebUrl(value: string): boolean {
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/** Host plus path, trimmed for display. */
export function displayUrl(value: string): string {
  try {
    const u = new URL(value)
    const path = u.pathname === '/' ? '' : u.pathname
    return `${u.host}${path}${u.search}`.slice(0, 120)
  } catch {
    return value.slice(0, 120)
  }
}

/** Infinite-scroll sentinel: calls onVisible when the element scrolls into view. */
export function observeVisible(el: Element | null, onVisible: () => void): () => void {
  if (!el || typeof IntersectionObserver === 'undefined') return () => {}
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) onVisible()
  })
  io.observe(el)
  return () => io.disconnect()
}
