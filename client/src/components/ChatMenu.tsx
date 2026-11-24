import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../api'
import { blockUser, unblockUser } from '../featureActions'
import { otherMember } from '../conv'
import { useAppState } from '../hooks'
import type { Conversation } from '../types'
import { confirmDialog, toast } from '../ui'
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
  const state = useAppState()
  const panel = usePanelState()
  const other = otherMember(conv, meId)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: globalThis.MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const showDmMenu = conv.type === 'dm' && !!other
  const blocked = other ? state.blockedIds.includes(other.id) : false

  const toggleBlock = async () => {
    setOpen(false)
    if (!other) return
    if (!blocked) {
      const ok = await confirmDialog({
        title: `Block ${other.displayName}?`,
        body: 'They will not be able to message you.',
        confirmLabel: 'Block',
        danger: true,
      })
      if (!ok) return
    }
    try {
      if (blocked) await unblockUser(other.id)
      else await blockUser(other.id)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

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

      {showDmMenu && (
        <div className="conv-menu-wrap" ref={rootRef}>
          <IconButton label="Chat options" testid="chat-menu" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <FIcon name="more" size={18} />
          </IconButton>
          {open && (
            <div className="conv-menu-pop chat-menu-pop" role="menu">
              <button type="button" role="menuitem" data-testid="block-user" onClick={() => void toggleBlock()}>
                <FIcon name="block" size={14} />
                {blocked ? 'Unblock' : 'Block user'}
              </button>
            </div>
          )}
        </div>
      )}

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
