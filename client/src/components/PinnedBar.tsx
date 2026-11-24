import { useState } from 'react'
import { actions } from '../actions'
import type { Conversation } from '../types'
import { FIcon } from './featureIcons'
import './features.css'
import './chat/scroll.css'

/**
 * Header strip showing a pinned message. A click jumps to that pin (loading it if it is not on screen)
 * and advances to the next pin.
 */
export function PinnedBar({ conv }: { conv: Conversation }) {
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted)
  const [index, setIndex] = useState(0)
  const [error, setError] = useState<string | null>(null)
  if (pins.length === 0) return null

  const i = index % pins.length
  const pin = pins[i]
  const text = pin.body || (pin.attachment ? pin.attachment.name : 'Pinned message')
  const position = pins.length > 1 ? ` ${i + 1} of ${pins.length}` : ''

  const jump = () => {
    setIndex((i + 1) % pins.length)
    setError(null)
    actions.jumpTo(conv.id, pin.id).catch(() => setError('That pinned message is no longer available'))
  }

  return (
    <>
      <button
        type="button"
        className="pinned-bar"
        data-testid="pinned-bar"
        onClick={jump}
        title="Jump to pinned message"
        aria-label={`Pinned message${position} from ${pin.author.displayName}: ${text}. Jump to it`}
      >
        <FIcon name="pin" size={14} />
        <span className="pinned-bar-text">
          <strong>Pinned{position}</strong>
          <span className="pinned-bar-snippet">
            <span className="pinned-bar-author">{pin.author.displayName}:</span>
            {text}
          </span>
        </span>
      </button>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </>
  )
}
