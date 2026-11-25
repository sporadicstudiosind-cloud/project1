import { useState } from 'react'
import { errorMessage } from '../api'
import { unblockUser } from '../featureActions'
import type { Conversation } from '../types'
import { ConvMenu } from './ConvMenu'
import { ProfileLayer } from './panel/ProfileCard'
import { SidePanel } from './panel/SidePanel'
import { togglePanel, usePanelState } from './panel/panelState'
import { FIcon } from './featureIcons'
import { IconButton } from './Icon'
import './features.css'

function InfoIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  )
}

/**
 * Chat header actions: the details-panel toggle (every chat), and for DMs the Block menu.
 * Also mounts the side panel and the profile popover layer, which render through portals.
 */
export function ChatMenu({ conv, meId }: { conv: Conversation; meId: number }) {
  const panel = usePanelState()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)

  return (
    <>
      <IconButton
        label={panel.open ? 'Hide chat details' : 'Show chat details'}
        testid="panel-toggle"
        className={panel.open ? 'panel-toggle on' : 'panel-toggle'}
        aria-pressed={panel.open}
        onClick={() => togglePanel()}
      >
        <InfoIcon />
      </IconButton>

      <IconButton
        label="Chat options"
        testid="chat-menu"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(e) => {
          const el = e.currentTarget
          setAnchor((a) => (a ? null : el))
        }}
      >
        <FIcon name="more" size={18} />
      </IconButton>
      {anchor && <ConvMenu conv={conv} meId={meId} anchor={anchor} variant="header" onClose={() => setAnchor(null)} />}

      <SidePanel conv={conv} meId={meId} />
      <ProfileLayer />
    </>
  )
}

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
