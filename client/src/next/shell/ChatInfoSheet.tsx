import { useEffect, type ReactNode } from 'react'
import { convTitle, memberName, NOTIFY_LABEL, notifyLevel, otherMember } from '../../conv'
import { setConversationPrefs } from '../../featureActions'
import { errorMessage } from '../../api'
import { InfoTab } from '../../components/panel/InfoTab'
import { MediaTab } from '../../components/panel/MediaTab'
import { StarredTab } from '../../components/panel/StarredTab'
import { ThreadView } from '../../components/panel/ThreadView'
import { OPEN_THREAD_EVENT, type OpenThreadDetail } from '../../components/panel/panelEvents'
import { closePanel, closeThread, openThread, setPanelTab, usePanelState, type PanelTab } from '../../components/panel/panelState'
import { setNotifyLevel } from '../../components/sidebar/sidebarActions'
import type { Conversation, NotifyLevel } from '../../types'
import { toast } from '../../ui'
import { Icon, Sheet, Tabs } from '../../ds'
import { openChatTheme } from './convActions'
import { AddPeople, GroupCrew } from './GroupCrew'
import { ArchiveGlyph } from './icons'
import '../../components/panel/panel.css'

const LEVELS: NotifyLevel[] = ['all', 'mentions', 'none']
const fail = (e: unknown) => toast.error(errorMessage(e))

/**
 * Chat info panel (opened by the top bar name or the dock). Every 1.4 side-panel tab (Info, Media & files,
 * Starred, Thread) plus every chat action from the 1.4 conversation menu and chat header.
 */
export function ChatInfoSheet({ conv, meId, staff, onGroupSettings }: { conv: Conversation; meId: number; staff: boolean; onGroupSettings: () => void }) {
  const panel = usePanelState()
  useEffect(() => {
    const onThread = (e: Event) => {
      const d = (e as CustomEvent<OpenThreadDetail>).detail
      openThread({ conversationId: d.conversationId, messageId: d.messageId })
    }
    window.addEventListener(OPEN_THREAD_EVENT, onThread)
    return () => window.removeEventListener(OPEN_THREAD_EVENT, onThread)
  }, [])
  useEffect(() => { if (panel.thread && panel.thread.conversationId !== conv.id) closeThread() }, [conv.id, panel.thread])

  const threadOpen = panel.thread !== null && panel.thread.conversationId === conv.id
  const tab: PanelTab = panel.tab === 'thread' && !threadOpen ? 'info' : panel.tab
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  const title = conv.type === 'dm' ? (other ? memberName(other) : 'Chat') : convTitle(conv, meId)
  const level = notifyLevel(conv)
  const isGroup = conv.type === 'group' && !conv.isGlobal
  const general = conv.globalKind === 'general'

  const tile = (id: string, label: string, icon: ReactNode, onClick: () => void, on = false) => (
    <button key={id} type="button" className={`nx-tile${on ? ' is-on' : ''}`} aria-pressed={on || undefined} data-testid={`info-${id}`} onClick={onClick}>{icon}<span>{label}</span></button>
  )
  const actionsBar = (
    <div className="nx-info-actions" data-testid="chat-actions">
      <div className="nx-tiles">
        {!conv.isGlobal && tile('pin', conv.pinned ? 'Unpin' : 'Pin', <Icon name="pin" size={20} />, () => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail), !!conv.pinned)}
        {(!conv.isGlobal || staff) && tile('theme', 'Theme', <Icon name="palette" size={20} />, openChatTheme)}
        {isGroup && tile('settings', 'Settings', <Icon name="settings" size={20} />, onGroupSettings)}
        {(!conv.isGlobal || general) && tile('archive', general ? (conv.archived ? 'Show' : 'Hide') : conv.archived ? 'Unarchive' : 'Archive', <ArchiveGlyph size={20} />, () => void setConversationPrefs(conv.id, { archived: !conv.archived }).catch(fail), !!conv.archived)}
      </div>
      <div className="nx-info-label">Notify me about</div>
      <div className="nx-info-notify" role="radiogroup" aria-label="Notifications for this chat">
        {LEVELS.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={l === level} className={`nx-chip${l === level ? ' is-on' : ''}`} onClick={() => { if (l !== level) void setNotifyLevel(conv, l).catch(fail) }}>
            {NOTIFY_LABEL[l]}
          </button>
        ))}
      </div>
    </div>
  )
  const tabs = [
    { id: 'info', label: 'Info', content: <InfoTab conv={conv} meId={meId}>{actionsBar}{isGroup && <><AddPeople conv={conv} /><GroupCrew conv={conv} /></>}</InfoTab> },
    { id: 'media', label: 'Media & files', content: <MediaTab conversationId={conv.id} /> },
    { id: 'starred', label: 'Starred', content: <StarredTab conversationId={conv.id} meId={meId} /> },
    ...(threadOpen && panel.thread
      ? [{ id: 'thread', label: 'Thread', content: (
          <ThreadView key={`${panel.thread.conversationId}-${panel.thread.messageId}`} conversationId={panel.thread.conversationId} messageId={panel.thread.messageId} meId={meId} />
        ) }]
      : []),
  ]

  return (
    <Sheet open={panel.open} onClose={closePanel} title={title}>
      <div className="nx-info" data-testid="side-panel" data-palette={conv.theme || undefined}>
        <Tabs tabs={tabs} value={tab} onChange={(id) => setPanelTab(id as PanelTab)} aria-label="Chat details" />
      </div>
    </Sheet>
  )
}
