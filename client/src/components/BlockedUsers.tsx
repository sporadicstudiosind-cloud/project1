import { useEffect, useState } from 'react'
import { errorMessage } from '../api'
import { featureApi } from '../featureApi'
import { unblockUser } from '../featureActions'
import { useAppState } from '../hooks'
import type { PublicUser } from '../types'
import { Avatar } from './Avatar'
import './features.css'

/** Settings section listing blocked users with an Unblock action. */
export function BlockedUsers() {
  const blockedKey = useAppState().blockedIds.join(',')
  const [users, setUsers] = useState<PublicUser[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    featureApi
      .listBlocks()
      .then((r) => {
        if (!cancelled) setUsers(r.users)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [blockedKey])

  const unblock = async (id: number) => {
    setError(null)
    try {
      await unblockUser(id)
      setUsers((cur) => cur?.filter((u) => u.id !== id) ?? null)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <>
      <div className="section-title">Blocked users</div>
      {users === null && !error && <p className="muted-text">Loading...</p>}
      {users !== null && users.length === 0 && <p className="muted-text">You have not blocked anyone.</p>}
      {users !== null && users.length > 0 && (
        <div className="blocked-list">
          {users.map((u) => (
            <div key={u.id} className="blocked-row" data-testid="blocked-user-row">
              <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={32} />
              <span className="blocked-name">
                {u.displayName} <span className="muted-text">@{u.username}</span>
              </span>
              <button type="button" className="btn small" data-testid="unblock-user" onClick={() => void unblock(u.id)}>
                Unblock
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
    </>
  )
}
