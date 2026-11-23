import { useState } from 'react'
import { errorMessage } from '../api'
import { setPinned } from '../featureActions'
import type { Conversation, Message } from '../types'
import { FIcon } from './featureIcons'
import { ForwardDialog } from './ForwardDialog'
import { IconButton } from './Icon'
import './features.css'

/** "Pinned" and "Forwarded" labels shown above a message bubble. */
export function MessageTags({ msg }: { msg: Message }) {
  if (!msg.pinned && !msg.forwarded) return null
  return (
    <div className="msg-tags">
      {msg.pinned && (
        <span className="tag pinned-tag" data-testid="pinned-label">
          <FIcon name="pin" size={11} /> Pinned
        </span>
      )}
      {msg.forwarded && (
        <span className="tag fwd-tag" data-testid="forwarded-label">
          Forwarded
        </span>
      )}
    </div>
  )
}

/** Hover-strip actions for the features sprint: pin/unpin and forward. */
export function MessageFeatureActions({ msg, conv }: { msg: Message; conv: Conversation }) {
  const [forwarding, setForwarding] = useState(false)
  const pinned = !!msg.pinned
  // In groups only owners and admins pin; in DMs either participant may.
  const canPin = conv.type === 'dm' || conv.myRole === 'owner' || conv.myRole === 'admin'

  const togglePin = async () => {
    try {
      await setPinned(conv.id, msg.id, !pinned)
    } catch (err) {
      window.alert(errorMessage(err))
    }
  }

  return (
    <>
      {canPin && (
        <IconButton label={pinned ? 'Unpin' : 'Pin'} testid="message-pin" onClick={() => void togglePin()}>
          <FIcon name="pin" size={16} />
        </IconButton>
      )}
      <IconButton label="Forward" testid="message-forward" onClick={() => setForwarding(true)}>
        <FIcon name="forward" size={16} />
      </IconButton>
      {forwarding && <ForwardDialog messageId={msg.id} onClose={() => setForwarding(false)} />}
    </>
  )
}
