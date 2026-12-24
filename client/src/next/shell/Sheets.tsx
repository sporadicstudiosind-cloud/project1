import { useState } from 'react'
import { actions } from '../../actions'
import { clearNotifs, markAllRead, markRead, useNotifs, useUnreadNotifs, type Notif } from '../../notifcenter'
import type { Conversation } from '../../types'
import { Button, Sheet } from '../../ds'
import '../../notifcenter.css'

const EMOJI: Record<Notif['kind'], string> = { message: '💬', mention: '@', announcement: '📣', update: '✨', staff: '🛡️', theme: '🎨', connection: '📶', info: '🔔' }
function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** The notification history of this device. */
export function NotifList({ onClose = () => undefined }: { onClose?: () => void }) {
  const items = useNotifs()
  const openItem = (n: Notif) => {
    markRead(n.id)
    onClose()
    if (n.conversationId) {
      void actions.openConversation(n.conversationId)
      if (n.messageId) window.dispatchEvent(new CustomEvent('sillychat:jump', { detail: { conversationId: n.conversationId, messageId: n.messageId } }))
    }
  }
  return (
    <ul className="nx-notifs">
      {items.map((n) => (
        <li key={n.id}>
          <button type="button" className={`nx-notif${n.read ? '' : ' is-unread'}`} onClick={() => openItem(n)}>
            <span className="nx-notif-icon" aria-hidden="true">{EMOJI[n.kind]}</span>
            <span className="nx-notif-text">
              <span className="nx-notif-title">{n.title}{(n.count ?? 1) > 1 ? ` (${n.count})` : ''}</span>
              <span className="nx-notif-body">{n.body}</span>
            </span>
            <span className="nx-notif-time">{ago(n.at)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

export function NotificationsSheet({ open, nudge, onClose }: { open: boolean; nudge?: unknown; onClose: () => void }) {
  const items = useNotifs()
  const unread = useUnreadNotifs()
  return (
    <Sheet nudge={nudge} open={open} onClose={onClose} title="Notifications">
      <div className="nx-sheet-body" data-testid="notification-center">
        <div className="nx-sheet-actions">
          <Button variant="ghost" size="sm" disabled={!unread} onClick={markAllRead}>Mark all read</Button>
          <Button variant="ghost" size="sm" disabled={!items.length} onClick={clearNotifs}>Clear</Button>
        </div>
        {items.length === 0 ? (
          <p className="nx-muted-text">You're all caught up. New messages, mentions and announcements show up here.</p>
        ) : (
          <NotifList onClose={onClose} />
        )}
      </div>
    </Sheet>
  )
}

/** Pinned messages of the open chat (the pinned count in the top bar opens this). */
export function PinnedSheet({ conv, nudge, onClose }: { conv: Conversation; nudge?: unknown; onClose: () => void }) {
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted)
  const [err, setErr] = useState<string | null>(null)
  return (
    <Sheet nudge={nudge} open onClose={onClose} title={`Pinned messages (${pins.length})`}>
      <div className="nx-sheet-body" data-testid="pinned-sheet">
        {pins.length === 0 && <p className="nx-muted-text">Nothing pinned here yet. Pin a message from its menu.</p>}
        {err && <p className="nx-error" role="alert">{err}</p>}
        <ul className="nx-notifs">
          {pins.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                className="nx-notif"
                onClick={() => { setErr(null); actions.jumpTo(conv.id, m.id).then(onClose, () => setErr('That pinned message is no longer available')) }}
              >
                <span className="nx-notif-text">
                  <span className="nx-notif-title">{m.author.displayName}</span>
                  <span className="nx-notif-body">{m.body || m.attachment?.name || 'Pinned message'}</span>
                </span>
                <span className="nx-notif-time">{new Date(m.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  )
}
