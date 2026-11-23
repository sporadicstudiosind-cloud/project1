import { useState } from 'react'
import type { Conversation } from '../types'
import { FIcon } from './featureIcons'
import './features.css'

const HIGHLIGHT_MS = 1600

/** Header strip showing a pinned message. Each click scrolls to one pin and advances to the next. */
export function PinnedBar({ conv }: { conv: Conversation }) {
  const pins = (conv.pinnedMessages ?? []).filter((m) => !m.deleted)
  const [index, setIndex] = useState(0)
  if (pins.length === 0) return null

  const i = index % pins.length
  const pin = pins[i]
  const snippet = pin.body || (pin.attachment ? pin.attachment.name : 'Pinned message')

  const jump = () => {
    setIndex((i + 1) % pins.length)
    // Scroll if the message is loaded; otherwise flash the bar itself.
    const el = document.querySelector<HTMLElement>(`.messages [data-message-id="${pin.id}"]`)
    const target = el ?? document.querySelector<HTMLElement>('[data-testid="pinned-bar"]')
    if (!target) return
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    target.classList.add('flash')
    window.setTimeout(() => target.classList.remove('flash'), HIGHLIGHT_MS)
  }

  return (
    <button type="button" className="pinned-bar" data-testid="pinned-bar" onClick={jump} title="Jump to pinned message">
      <FIcon name="pin" size={14} />
      <span className="pinned-bar-text">
        <strong>Pinned{pins.length > 1 ? ` ${i + 1} of ${pins.length}` : ''}</strong>
        <span className="pinned-bar-snippet">{snippet}</span>
      </span>
    </button>
  )
}
