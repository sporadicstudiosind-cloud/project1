import { actions } from '../../actions'
import { setConversationPrefs } from '../../featureActions'
import { errorMessage } from '../../api'
import { toast } from '../../ui'
import type { Conversation } from '../../types'
import '../../general.css'

function Hash() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M5 9h15M4 15h15M10 3 8 21M16 3l-2 18" />
    </svg>
  )
}

/** The site-wide #general channel, shown right below the Suggestion box in the list. */
export function GeneralRow({ conv, active }: { conv: Conversation; active: boolean }) {
  return (
    <button
      type="button"
      className={`suggestion-box-row general-row${active ? ' active' : ''}`}
      data-testid="general-channel"
      aria-current={active ? 'true' : undefined}
      aria-label={`general channel${conv.unreadCount > 0 ? `, ${conv.unreadCount} unread` : ''}`}
      onClick={() => void actions.openConversation(conv.id)}
    >
      <span className="sb-icon general-hash"><Hash /></span>
      <span className="sb-label">general</span>
      {conv.notify === 'none' && <span className="general-muted" title="Muted" aria-hidden="true">🔕</span>}
      {conv.unreadCount > 0 && (
        <span className="unread-badge" data-testid="general-channel-unread" aria-hidden="true">
          {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
        </span>
      )}
    </button>
  )
}

/** Shown at the bottom of the list while #general is hidden for this user. */
export function ShowGeneralLink({ conv }: { conv: Conversation }) {
  return (
    <button
      type="button"
      className="show-general-link"
      data-testid="show-general"
      onClick={() => void setConversationPrefs(conv.id, { archived: false }).catch((e) => toast.error(errorMessage(e)))}
    >
      Show #general
    </button>
  )
}
