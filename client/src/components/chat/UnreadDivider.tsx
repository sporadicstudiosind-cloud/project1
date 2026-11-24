import './scroll.css'

/** "New messages" marker placed above the first message the viewer had not read when they opened the chat. */
export function UnreadDivider({ count }: { count?: number }) {
  const label = count !== undefined && count > 1 ? `${count} new messages` : 'New messages'
  return (
    <div className="unread-divider" role="separator" aria-label={label} data-unread-divider data-testid="unread-divider">
      <span>{label}</span>
    </div>
  )
}
