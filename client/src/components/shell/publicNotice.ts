import type { PublicNotice } from '../../announce'

// The login-page notice. The server answers from its own storage (GET /api/public/notice), so it works while the
// database is down. The last good answer is kept here so the page can still show it when the fetch itself fails.
const KEY = 'sillychat-public-notice'

function valid(v: unknown): v is PublicNotice {
  return !!v && typeof v === 'object' && typeof (v as PublicNotice).text === 'string' && typeof (v as PublicNotice).on === 'boolean'
}

/** The notice from the last successful fetch on this browser, or null. */
export function readCachedNotice(): PublicNotice | null {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
    return valid(v) ? v : null
  } catch {
    return null
  }
}

function cacheNotice(n: PublicNotice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(n))
  } catch {
    // storage blocked: the fetched notice still shows
  }
}

/** Fetches the notice (no auth, no database). Resolves null when it cannot be read; the caller keeps the cache. */
export async function fetchPublicNotice(): Promise<PublicNotice | null> {
  const res = await fetch('/api/public/notice', { headers: { Accept: 'application/json' } })
  if (!res.ok) return null
  const data: unknown = await res.json().catch(() => null)
  if (!valid(data)) return null
  const n: PublicNotice = { text: data.text.slice(0, 300), on: data.on }
  cacheNotice(n)
  return n
}
