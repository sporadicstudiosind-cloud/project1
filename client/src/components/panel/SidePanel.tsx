import { useEffect, useRef, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { convTitle, memberName, otherMember } from '../../conv'
import { usePresence } from '../../motion/usePresence'
import type { Conversation } from '../../types'
import { Icon, IconButton } from '../Icon'
import { InfoTab } from './InfoTab'
import { MediaTab } from './MediaTab'
import { OPEN_THREAD_EVENT, type OpenThreadDetail } from './panelEvents'
import { closePanel, closeThread, openThread, setPanelTab, usePanelState, type PanelTab } from './panelState'
import { StarredTab } from './StarredTab'
import { ThreadView } from './ThreadView'
import './panel.css'

interface SidePanelProps {
  conv: Conversation
  meId: number
}

/**
 * Right-hand panel for the open chat. A 340px sheet on desktop, full screen under 768px.
 * Rendered into document.body so the chat layout does not change. Renders nothing while closed,
 * but keeps listening for sillychat:open-thread.
 */
export function SidePanel({ conv, meId }: SidePanelProps) {
  const panel = usePanelState()
  // Stays mounted for the exit animation (sheet slides out) before it unmounts.
  const { present, closing } = usePresence(panel.open, 220)
  const asideRef = useRef<HTMLElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const onThread = (e: CustomEvent<OpenThreadDetail>) => {
      openThread({ conversationId: e.detail.conversationId, messageId: e.detail.messageId })
    }
    window.addEventListener(OPEN_THREAD_EVENT, onThread)
    return () => window.removeEventListener(OPEN_THREAD_EVENT, onThread)
  }, [])

  // A thread belongs to one conversation; drop it when the chat changes.
  useEffect(() => {
    if (panel.thread && panel.thread.conversationId !== conv.id) closeThread()
  }, [conv.id, panel.thread])

  // Move focus into the panel when it opens; hand it back when it closes.
  useEffect(() => {
    if (!panel.open) return
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    asideRef.current?.focus()
    return () => {
      const back = returnFocusRef.current
      if (back && document.contains(back)) back.focus()
    }
  }, [panel.open])

  if (!present) return null

  const tab: PanelTab = panel.tab === 'thread' && !panel.thread ? 'info' : panel.tab
  const threadOpen = panel.thread !== null && panel.thread.conversationId === conv.id
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  const title = tab === 'thread' ? 'Thread' : conv.type === 'dm' ? other ? memberName(other) : 'Chat' : convTitle(conv, meId)

  const tabs: { id: PanelTab; label: string }[] = [
    { id: 'info', label: 'Info' },
    { id: 'media', label: 'Media & files' },
    { id: 'starred', label: 'Starred' },
    ...(threadOpen ? [{ id: 'thread' as const, label: 'Thread' }] : []),
  ]

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape') return
    // Menus and dialogs handle their own Escape.
    if ((e.target as HTMLElement).closest('[role="menu"],[role="listbox"],[role="dialog"]')) return
    closePanel()
  }

  return createPortal(
    <aside
      ref={asideRef}
      className="side-panel"
      data-palette={conv.theme || undefined}
      role="complementary"
      aria-label={`Details for ${title}`}
      data-testid="side-panel"
      data-closing={closing ? '' : undefined}
      inert={closing}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="sp-head">
        {tab === 'thread' && (
          <IconButton label="Back to details" testid="panel-thread-back" className="sp-back" onClick={() => { closeThread(); setPanelTab('info') }}>
            <Icon name="back" />
          </IconButton>
        )}
        <div className="sp-title">{title}</div>
        <IconButton label="Close panel" testid="panel-close" onClick={closePanel}>
          <Icon name="close" />
        </IconButton>
      </header>

      <div className="sp-tabs" role="tablist" aria-label="Panel sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`panel-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="panel-tabpanel"
            tabIndex={tab === t.id ? 0 : -1}
            className={tab === t.id ? 'on' : ''}
            data-testid={`panel-tab-${t.id}`}
            onClick={() => setPanelTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className={`sp-body${tab === 'thread' ? ' is-thread' : ''}`} role="tabpanel" id="panel-tabpanel" aria-labelledby={`panel-tab-${tab}`}>
        {tab === 'info' && <InfoTab conv={conv} meId={meId} />}
        {tab === 'media' && <MediaTab conversationId={conv.id} />}
        {tab === 'starred' && <StarredTab conversationId={conv.id} meId={meId} />}
        {tab === 'thread' && panel.thread && (
          <ThreadView key={`${panel.thread.conversationId}-${panel.thread.messageId}`} conversationId={panel.thread.conversationId} messageId={panel.thread.messageId} meId={meId} />
        )}
      </div>
    </aside>,
    document.body,
  )
}
