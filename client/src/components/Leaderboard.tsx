import { useEffect, useId, useRef, useState } from 'react'
import { api, errorMessage } from '../api'
import { useAppState } from '../hooks'
import type { LeaderboardEntry, LeaderboardResponse } from '../types'
import { Menu, toast, type MenuAnchor } from '../ui'
import { useFocusTrap } from '../ui/focus'
import { useEscape } from '../ui/overlays'
import { Avatar } from './Avatar'
import { ROLE_RANK } from './admin/access'
import { dispatchProfile } from './panel/panelEvents'
import './leaderboard.css'

const MEDALS = ['🥇', '🥈', '🥉']

function Row({ entry, rank, canHide, onMenu }: {
  entry: LeaderboardEntry
  rank: number
  canHide: boolean
  onMenu: (a: MenuAnchor, e: LeaderboardEntry) => void
}) {
  const u = entry.user
  const podium = rank <= 3
  return (
    <li className={`lb-row${podium ? ` lb-podium lb-p${rank}` : ''}`} data-testid={`leaderboard-row-${u.id}`}>
      <span className="lb-rank" aria-label={`Rank ${rank}`}>{podium ? MEDALS[rank - 1] : `#${rank}`}</span>
      <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={podium ? 44 : 36} />
      <button
        type="button" className="lb-who"
        onClick={(e) => dispatchProfile({ userId: u.id, x: e.clientX || 80, y: e.clientY || 80 })}
      >
        <span className="lb-name">{u.displayName}</span>
        <span className="lb-badges" aria-label="Achievement badges">{entry.badges.join(' ')}</span>
      </button>
      <span className="lb-count" title={`${entry.messages} messages`}>
        <strong>{entry.achievements}</strong>
        <span className="lb-count-label">{entry.achievements === 1 ? 'achievement' : 'achievements'}</span>
      </span>
      {canHide && (
        <button
          type="button" className="lb-more" aria-label={`Options for ${u.displayName}`} data-testid="leaderboard-more"
          onClick={(e) => onMenu(e.currentTarget, entry)}
        >
          ⋮
        </button>
      )}
    </li>
  )
}

/** Achievement leaderboard (GET /api/leaderboard): top 25 with a podium, the viewer's own rank pinned below. */
export function Leaderboard({ onClose }: { onClose: () => void }) {
  const me = useAppState().me
  const [data, setData] = useState<LeaderboardResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; entry: LeaderboardEntry } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  useFocusTrap(ref, true)
  useEscape(onClose)

  useEffect(() => {
    api.leaderboard().then(setData).catch((err) => setError(errorMessage(err)))
  }, [])

  const myRank = me ? ROLE_RANK[me.role] ?? 0 : 0
  const canHide = (e: LeaderboardEntry) => !!me && myRank >= 1 && e.user.id !== me.id && myRank > (ROLE_RANK[e.user.role] ?? 0)

  const hide = async (e: LeaderboardEntry) => {
    try {
      await api.setLeaderboardHidden(e.user.id, true)
      setData((d) => (d ? { ...d, entries: d.entries.filter((x) => x.user.id !== e.user.id) } : d))
      toast.success(`${e.user.displayName} is hidden from the leaderboard`)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const mine = data?.me
  return (
    <div className="lb-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="lb-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid="leaderboard-dialog">
        <header className="lb-head">
          <h2 id={titleId} className="lb-title"><span aria-hidden="true">🏆</span> Leaderboard</h2>
          <button type="button" className="lb-close" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <p className="lb-sub">Ranked by achievements earned, then messages sent.</p>
        {error && <div className="form-error">{error}</div>}
        {!data && !error && <p className="lb-empty">Loading...</p>}
        {data && data.entries.length === 0 && <p className="lb-empty">Nobody is on the board yet.</p>}
        {data && (
          <ol className="lb-list">
            {data.entries.map((e, i) => (
              <Row key={e.user.id} entry={e} rank={i + 1} canHide={canHide(e)} onMenu={(anchor, entry) => setMenu({ anchor, entry })} />
            ))}
          </ol>
        )}
        {mine && me && (
          <div className="lb-me" data-testid="leaderboard-me">
            <span className="lb-rank">{mine.rank ? `#${mine.rank}` : '-'}</span>
            <Avatar name={me.displayName} color={me.avatarColor} url={me.avatarUrl} size={32} />
            <span className="lb-who"><span className="lb-name">You</span></span>
            <span className="lb-count">
              <strong>{mine.achievements}</strong>
              <span className="lb-count-label">{mine.rank ? 'achievements' : 'achievements (hidden)'}</span>
            </span>
          </div>
        )}
      </div>
      {menu && (
        <Menu
          anchor={menu.anchor} label="Leaderboard options" onClose={() => setMenu(null)}
          items={[{ label: 'Hide from leaderboard', testid: 'leaderboard-hide', onSelect: () => void hide(menu.entry) }]}
        />
      )}
    </div>
  )
}
