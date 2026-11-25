import { useEffect, useRef } from 'react'
import { adminApi } from '../../adminApi'
import { readDismissedAnnouncement, setAnnouncement, useAnnouncement, writeDismissedAnnouncement } from '../../modstate'
import { recordNotif } from '../../notifcenter'
import { toast } from '../../ui'

/**
 * Site-wide announcement, shown as a toast at the top (it stays until dismissed) and kept in the Notification Center.
 * Loaded from /api/meta and updated live by the `announcement` socket event.
 */
export function AnnouncementBanner() {
  const text = useAnnouncement()
  const shown = useRef<{ text: string; id: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    adminApi
      .meta()
      .then((meta) => {
        if (!cancelled && typeof meta.announcement === 'string') setAnnouncement(meta.announcement)
      })
      .catch(() => {
        // Nothing to show if meta is unreachable; the socket event still delivers updates.
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (shown.current && shown.current.text !== text) {
      toast.dismiss(shown.current.id)
      shown.current = null
    }
    if (!text || text === readDismissedAnnouncement() || shown.current) return
    const id = toast.action(text, {
      title: 'Announcement',
      label: 'Got it',
      duration: 0,
      testid: 'announcement-banner',
      onClick: () => writeDismissedAnnouncement(text),
    })
    shown.current = { text, id }
    recordNotif({ kind: 'announcement', title: 'Announcement', body: text, group: `announce-${text.slice(0, 40)}` })
  }, [text])

  return null
}
