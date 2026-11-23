import { useEffect, useState } from 'react'
import { adminApi } from '../../adminApi'
import { readDismissedAnnouncement, setAnnouncement, useAnnouncement, writeDismissedAnnouncement } from '../../modstate'

/** Site-wide announcement shown above the app. Loaded from /api/meta, updated live by the `announcement` socket event. */
export function AnnouncementBanner() {
  const text = useAnnouncement()
  const [dismissed, setDismissed] = useState(readDismissedAnnouncement)

  useEffect(() => {
    let cancelled = false
    adminApi
      .meta()
      .then((meta) => {
        if (!cancelled && typeof meta.announcement === 'string') setAnnouncement(meta.announcement)
      })
      .catch(() => {
        // No banner if meta is unreachable; the socket event still delivers updates.
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (!text || text === dismissed) return null

  return (
    <div className="announcement-banner" role="status" data-testid="announcement-banner">
      <span className="announcement-label">Announcement</span>
      <span className="announcement-text">{text}</span>
      <button
        type="button"
        className="icon-btn announcement-dismiss"
        aria-label="Dismiss announcement"
        onClick={() => {
          writeDismissedAnnouncement(text)
          setDismissed(text)
        }}
      >
        ×
      </button>
    </div>
  )
}
