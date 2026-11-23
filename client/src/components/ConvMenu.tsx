import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { actions } from '../actions'
import { setConversationPrefs } from '../featureActions'
import type { Conversation } from '../types'
import { FIcon } from './featureIcons'
import { IconButton } from './Icon'
import './features.css'

/** Per-row menu in the sidebar: pin, archive, mute. */
export function ConvMenu({ conv }: { conv: Conversation }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: globalThis.MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // The row is a clickable div that opens the conversation; menu clicks must not do that.
  const run = (fn: () => Promise<void>) => (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    setOpen(false)
    fn().catch(() => {})
  }

  return (
    <div className="conv-menu-wrap" ref={rootRef} onClick={(e) => e.stopPropagation()}>
      <IconButton
        label="Conversation options"
        testid="conv-menu"
        className="conv-menu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
        }}
      >
        <FIcon name="more" size={16} />
      </IconButton>
      {open && (
        <div className="conv-menu-pop" role="menu">
          <button type="button" role="menuitem" data-testid="conv-pin" onClick={run(() => setConversationPrefs(conv.id, { pinned: !conv.pinned }))}>
            <FIcon name="pin" size={14} />
            {conv.pinned ? 'Unpin' : 'Pin to top'}
          </button>
          <button type="button" role="menuitem" data-testid="conv-archive" onClick={run(() => setConversationPrefs(conv.id, { archived: !conv.archived }))}>
            <FIcon name="archive" size={14} />
            {conv.archived ? 'Unarchive' : 'Archive'}
          </button>
          <button type="button" role="menuitem" data-testid="conv-mute" onClick={run(() => actions.setMuted(conv.id, !conv.muted))}>
            {conv.muted ? 'Unmute' : 'Mute'}
          </button>
        </div>
      )}
    </div>
  )
}
