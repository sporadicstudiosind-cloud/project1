import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../api'
import { blockUser, unblockUser } from '../featureActions'
import { otherMember } from '../conv'
import { useAppState } from '../hooks'
import type { Conversation } from '../types'
import { FIcon } from './featureIcons'
import { IconButton } from './Icon'
import './features.css'

/** DM header menu. Currently holds Block / Unblock for the other person. */
export function ChatMenu({ conv, meId }: { conv: Conversation; meId: number }) {
  const state = useAppState()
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

  if (conv.type !== 'dm' || !other) return null
  const blocked = state.blockedIds.includes(other.id)

  const toggleBlock = async () => {
    setOpen(false)
    if (!blocked && !window.confirm(`Block ${other.displayName}? They will not be able to message you.`)) return
    try {
      if (blocked) await unblockUser(other.id)
      else await blockUser(other.id)
    } catch (err) {
      window.alert(errorMessage(err))
    }
  }

  return (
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

