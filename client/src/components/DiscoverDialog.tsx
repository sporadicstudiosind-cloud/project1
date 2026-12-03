import { useEffect, useRef, useState } from 'react'
import { VerifiedTick } from './VerifiedTick'
import { CustomRoleBadges } from './roles/CustomRoleBadges'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import type { PublicUser } from '../types'
import { Avatar } from './Avatar'
import { UserLink } from './UserLink'
import { Modal } from './Modal'
import { RoleBadge } from './RoleBadge'

type DiscoverUser = PublicUser & { createdAt?: number }

/** Browse public profiles (GET /api/users/discover). Users who hid their profile in Settings → Privacy don't appear. */
export function DiscoverDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const [users, setUsers] = useState<DiscoverUser[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState<number | null>(null)
  const seq = useRef(0)

  const load = async (query: string, offset: number) => {
    const id = ++seq.current
    setLoading(true)
    setError(null)
    try {
      const res = await api.discoverUsers(query, offset)
      if (id !== seq.current) return
      setUsers((prev) => (offset ? [...prev, ...res.users] : res.users))
      setHasMore(res.hasMore)
    } catch (err) {
      if (id === seq.current) setError(errorMessage(err))
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }

  useEffect(() => {
    const t = setTimeout(() => void load(q.trim(), 0), q ? 250 : 0)
    return () => clearTimeout(t)
  }, [q])

  const message = async (u: PublicUser) => {
    if (starting) return
    setStarting(u.id)
    try {
      const { conversation } = await api.createDm(u.id)
      actions.upsertConversation(conversation)
      await actions.openConversation(conversation.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setStarting(null)
    }
  }

  return (
    <Modal title="Discover people" onClose={onClose}>
      <div className="stack discover" data-testid="discover-dialog">
        <input
          className="input"
          autoFocus
          placeholder="Search people by name or @handle"
          maxLength={64}
          value={q}
          data-testid="discover-search"
          onChange={(e) => setQ(e.target.value)}
        />
        {error && <div className="form-error">{error}</div>}
        <ul className="discover-grid" aria-busy={loading}>
          {users.map((u) => (
            <li key={u.id} className="discover-card" data-testid="discover-card">
              <div className="discover-avatar">
                <UserLink userId={u.id} name={u.displayName} variant="avatar" testid="discover-avatar">
                  <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={48} />
                </UserLink>
                {u.online && <span className="discover-online" aria-label="Online" />}
              </div>
              <div className="discover-info">
                <div className="discover-name">
                  <UserLink userId={u.id} name={u.displayName} testid="discover-name">{u.displayName}</UserLink><VerifiedTick verified={u.verified} /> <RoleBadge role={u.role} /> <CustomRoleBadges roles={u.customRoles} max={2} />
                </div>
                <div className="muted-text">@{u.username}</div>
                {u.bio && <p className="discover-bio">{u.bio}</p>}
              </div>
              <button
                className="btn primary small"
                data-testid="discover-message"
                disabled={starting !== null}
                onClick={() => void message(u)}
              >
                {starting === u.id ? 'Opening…' : 'Message'}
              </button>
            </li>
          ))}
        </ul>
        {!loading && users.length === 0 && (
          <p className="muted-text discover-empty">{q ? `No one matches "${q.trim()}".` : 'No one else is here yet.'}</p>
        )}
        {loading && <p className="muted-text discover-empty">Loading…</p>}
        {hasMore && !loading && (
          <button className="btn" data-testid="discover-more" onClick={() => void load(q.trim(), users.length)}>
            Load more
          </button>
        )}
      </div>
    </Modal>
  )
}
