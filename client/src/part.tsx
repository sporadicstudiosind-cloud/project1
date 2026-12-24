import { useEffect, useState, type ComponentType } from 'react'
import { toast } from './ui'

/* Pieces of the app that are downloaded when they are first needed instead of on every visit.
   part(load) gives a component that fetches its code the first time it is shown; warm() fetches it early. */

const RELOADED = 'sc-part-reload'

/** A new version was published while this tab was open, so the old piece is gone: refresh once to get the new one. */
function refreshOnce(): boolean {
  if (!navigator.onLine) return false
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 60_000) return false
    sessionStorage.setItem(RELOADED, String(Date.now()))
  } catch { return false }
  location.reload()
  return true
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface Part<P> { (props: P): React.ReactNode; warm: () => Promise<unknown> }

export function part<P extends object>(load: () => Promise<ComponentType<P>>): Part<P> {
  let ready: ComponentType<P> | null = null
  let going: Promise<ComponentType<P>> | null = null
  const get = () => (going ??= load().then((c) => (ready = c), (e) => { going = null; throw e }))
  function Part(props: P) {
    const [, shown] = useState(0)
    useEffect(() => {
      if (ready) return
      let live = true
      const done = () => { if (live) shown(1) }
      get().then(done, () => wait(1200).then(get).then(done, () => {
        if (live && !refreshOnce()) toast.error('That part did not load. Check your connection and try again.')
      }))
      return () => { live = false }
    }, [])
    const C = ready
    return C ? <C {...props} /> : null
  }
  return Object.assign(Part, { warm: () => get().catch(() => undefined) })
}

/** Fetches parts one at a time once the page has settled, so opening them later is instant. Skipped on data saver. */
export function warmLater(parts: { warm: () => Promise<unknown> }[]): () => void {
  if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return () => undefined
  let live = true
  const t = window.setTimeout(async () => {
    for (const p of parts) { if (!live) return; await p.warm() }
  }, 3500)
  return () => { live = false; window.clearTimeout(t) }
}
