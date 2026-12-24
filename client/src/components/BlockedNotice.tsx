import { useState } from 'react'
import { errorMessage } from '../api'
import { unblockUser } from '../featureActions'

/** Shown above the composer in a DM the viewer has blocked. */
export function BlockedNotice({ userId, name }: { userId: number; name: string }) {
  const [error, setError] = useState<string | null>(null)
  const unblock = async () => {
    setError(null)
    try {
      await unblockUser(userId)
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  return (
    <div className="blocked-notice" data-testid="blocked-notice">
      <span>
        You blocked this user{name ? ` (${name})` : ''}.
      </span>
      <button type="button" className="link-btn" onClick={() => void unblock()}>
        Unblock
      </button>
      {error && <span className="form-error">{error}</span>}
    </div>
  )
}
