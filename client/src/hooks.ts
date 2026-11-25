import { useEffect, useState, useSyncExternalStore } from 'react'
import { api } from './api'
import { store, type State } from './store'
import type { PublicUser } from './types'

export function useAppState(): State {
  return useSyncExternalStore(store.subscribe, store.getState)
}

/** Debounced user search for the people pickers. */
export function useUserSearch() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PublicUser[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      // Empty box: suggested people (most messaged, then most connected, then everyone else).
      let cancelled = false
      setLoading(true)
      api
        .suggestedUsers()
        .then((r) => !cancelled && setResults(r.users))
        .catch(() => !cancelled && setResults([]))
        .finally(() => !cancelled && setLoading(false))
      return () => {
        cancelled = true
      }
    }
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      api
        .searchUsers(q)
        .then((r) => {
          if (!cancelled) setResults(r.users)
        })
        .catch(() => {
          if (!cancelled) setResults([])
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query])

  return { query, setQuery, results, loading }
}
