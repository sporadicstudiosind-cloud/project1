import type { KeyboardEvent } from 'react'
import type { PublicUser } from '../types'
import { Avatar } from './Avatar'

interface UserResultsProps {
  query: string
  results: PublicUser[]
  loading: boolean
  selectedIds?: number[]
  excludeIds?: number[]
  onPick: (user: PublicUser) => void
}

/** Clickable list of people from a user search. */
export function UserResults({ query, results, loading, selectedIds = [], excludeIds = [], onPick }: UserResultsProps) {
  const visible = results.filter((u) => !excludeIds.includes(u.id))

  if (!query.trim()) return <p className="muted-text">Type a name or username to find people.</p>
  if (visible.length === 0) return <p className="muted-text">{loading ? 'Searching...' : 'No people found.'}</p>

  return (
    <div className="result-list">
      {visible.map((u) => {
        const selected = selectedIds.includes(u.id)
        const select = () => onPick(u)
        return (
          <div
            key={u.id}
            role="button"
            tabIndex={0}
            className={`result-item${selected ? ' selected' : ''}`}
            data-testid="user-search-result"
            data-user-id={u.id}
            onClick={select}
            onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                select()
              }
            }}
          >
            <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={34} />
            <div className="result-text">
              <div className="result-name">{u.displayName}</div>
              <div className="muted-text">@{u.username}</div>
            </div>
            {selected && <span className="badge-role">Selected</span>}
          </div>
        )
      })}
    </div>
  )
}
