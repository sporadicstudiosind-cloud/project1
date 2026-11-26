import { useEffect, useState } from 'react'
import { api } from '../api'

// ---- prefs ---- The viewer's own leaderboard rank (null = unranked/hidden), fetched lazily and cached briefly.
let cache: { at: number; rank: number | null } | null = null
const TTL = 60_000

export function useMyLeaderboardRank(enabled: boolean): number | null {
  const [rank, setRank] = useState<number | null>(cache && Date.now() - cache.at < TTL ? cache.rank : null)
  useEffect(() => {
    if (!enabled) return
    if (cache && Date.now() - cache.at < TTL) return
    let cancelled = false
    api.leaderboard().then((res) => {
      cache = { at: Date.now(), rank: res.me.rank }
      if (!cancelled) setRank(res.me.rank)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [enabled])
  return enabled ? rank : null
}
