/** The first GET /api/meta of the page, shared by everything that needs it at startup (transport, GIFs, calls, branding). */
let first: Promise<Record<string, unknown>> | null = null
export function metaOnce(): Promise<Record<string, unknown>> {
  first ??= fetch('/api/meta', { headers: { Accept: 'application/json' }, cache: 'no-store' }).then((r) => {
    if (!r.ok) throw new Error(`meta ${r.status}`)
    return r.json() as Promise<Record<string, unknown>>
  }).catch((e) => { first = null; throw e })
  return first
}
