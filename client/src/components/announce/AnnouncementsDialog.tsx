import { useEffect, useState } from 'react'
import { announceApi, markAnnouncementsSeen, type AnnouncementItem } from '../../announce'
import { errorMessage } from '../../api'
import type { Me } from '../../types'
import { confirmDialog } from '../../ui'
import { Modal } from '../Modal'
import { AnnounceCard } from './AnnounceCard'

/** The Announcements panel: newest first, 20 at a time with a cursor. Opening it marks the feed as read. */
export function AnnouncementsDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const [items, setItems] = useState<AnnouncementItem[]>([])
  const [cursor, setCursor] = useState<number | null>(null)
  const [canBroadcast, setCanBroadcast] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    announceApi
      .list()
      .then((page) => {
        if (cancelled) return
        setItems(page.items)
        setCursor(page.nextCursor)
        setCanBroadcast(page.canBroadcast)
        if (page.items[0]) markAnnouncementsSeen(me.id, page.items[0].id)
      })
      .catch((err) => !cancelled && setError(errorMessage(err)))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [me.id])

  const loadMore = async () => {
    if (cursor == null || loading) return
    setLoading(true)
    setError(null)
    try {
      const page = await announceApi.list(cursor)
      setItems((prev) => [...prev, ...page.items])
      setCursor(page.nextCursor)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  const remove = async (id: number) => {
    const ok = await confirmDialog({ title: 'Delete this announcement?', body: 'People will no longer see it in the feed.', confirmLabel: 'Delete', danger: true })
    if (!ok) return
    try {
      await announceApi.remove(id)
      setItems((prev) => prev.filter((x) => x.id !== id))
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const update = (next: AnnouncementItem) => setItems((prev) => prev.map((x) => (x.id === next.id ? next : x)))

  return (
    <Modal title="Announcements" onClose={onClose}>
      <div className="announce-feed stack" data-testid="announcements-dialog">
        {error && <div className="form-error" role="alert">{error}</div>}
        {!loading && items.length === 0 && !error && <p className="muted-text">No announcements yet.</p>}
        {items.map((item) => (
          <AnnounceCard
            key={item.id}
            item={item}
            canBroadcast={canBroadcast}
            onChange={update}
            onDelete={canBroadcast ? remove : undefined}
          />
        ))}
        {cursor != null && (
          <button type="button" className="btn block" data-testid="announcements-more" disabled={loading} onClick={loadMore}>
            {loading ? 'Loading...' : 'Load more'}
          </button>
        )}
      </div>
    </Modal>
  )
}
