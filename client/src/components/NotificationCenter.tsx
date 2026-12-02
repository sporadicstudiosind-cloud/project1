import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { actions } from '../actions'
import { clearNotifs, markAllRead, markRead, useNotifs, useUnreadNotifs, type Notif } from '../notifcenter'
import '../notifcenter.css'

const EMOJI: Record<Notif['kind'], string> = {
  message: '💬', mention: '@', announcement: '📣', update: '✨', staff: '🛡️', theme: '🎨', connection: '📶', info: '🔔',
}

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** 🔔 with an unread badge; opens a glassy panel listing recent notifications. */
export function NotificationCenter() {
  const unread = useUnreadNotifs()
  const items = useNotifs()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // The panel is portalled to <body> and placed under the bell: inside the sidebar it was clipped (the sidebar's
  // overflow and glass backdrop-filter both trap it).
  const [pos, setPos] = useState<CSSProperties | null>(null)
  useEffect(() => {
    if (!open) return
    const place = () => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const vw = window.innerWidth
      const width = Math.min(360, vw - 16)
      const left = Math.max(8, Math.min(r.left - 8, vw - width - 8))
      setPos({ position: 'fixed', top: r.bottom + 8, left, right: 'auto', width })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])

  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !panelRef.current?.contains(t)) setOpen(false) }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [open])

  const openItem = (n: Notif) => {
    markRead(n.id)
    setOpen(false)
    if (n.conversationId) {
      void actions.openConversation(n.conversationId)
      if (n.messageId) window.dispatchEvent(new CustomEvent('sillychat:jump', { detail: { conversationId: n.conversationId, messageId: n.messageId } }))
    }
  }

  return (
    <div className="nc" ref={ref}>
      <button
        type="button"
        className="icon-btn nc-bell"
        data-testid="notification-center-button"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && <span className="nc-badge" data-testid="notification-center-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && pos && createPortal(
        <div className="nc-panel" ref={panelRef} style={pos} role="dialog" aria-label="Notifications" data-testid="notification-center">
          <div className="nc-head">
            <span className="nc-title">Notifications</span>
            <span className="nc-actions">
              <button type="button" className="link-btn" disabled={!unread} onClick={markAllRead}>Mark all read</button>
              <button type="button" className="link-btn" disabled={!items.length} onClick={clearNotifs}>Clear</button>
            </span>
          </div>
          {items.length === 0 ? (
            <p className="nc-empty">You're all caught up. New messages, mentions and announcements show up here.</p>
          ) : (
            <ul className="nc-list">
              {items.map((n) => (
                <li key={n.id}>
                  <button type="button" className={`nc-item${n.read ? '' : ' is-unread'}`} onClick={() => openItem(n)}>
                    <span className={`nc-icon nc-${n.kind}`} aria-hidden="true">{EMOJI[n.kind]}</span>
                    <span className="nc-text">
                      <span className="nc-item-title">
                        {n.title}
                        {(n.count ?? 1) > 1 && <span className="nc-count">{n.count}</span>}
                      </span>
                      <span className="nc-body">{n.body}</span>
                    </span>
                    <span className="nc-time">{ago(n.at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
