import { useEffect } from 'react'
import { actions } from '../../actions'
import { convTitle, memberName, NOTIFY_LABEL, notifyLevel, otherMember } from '../../conv'
import { setConversationPrefs } from '../../featureActions'
import { errorMessage } from '../../api'
import { InfoTab } from '../../components/panel/InfoTab'
import { MediaTab } from '../../components/panel/MediaTab'
import { StarredTab } from '../../components/panel/StarredTab'
import { ThreadView } from '../../components/panel/ThreadView'
import { OPEN_THREAD_EVENT, type OpenThreadDetail } from '../../components/panel/panelEvents'
import { closePanel, closeThread, openThread, setPanelTab, usePanelState, type PanelTab } from '../../components/panel/panelState'
import { markConversationRead, setNotifyLevel } from '../../components/sidebar/sidebarActions'
import type { Conversation, NotifyLevel } from '../../types'
import { toast } from '../../ui'
import { Button, Icon, Sheet, Tabs } from '../../ds'
import { leaveGroup, openChatTheme } from './convActions'
import { toggleBlockUser } from '../../components/ConvMenu'
import { AddPeople, GroupCrew } from './GroupCrew'
import { ArchiveGlyph } from './icons'
import '../../components/panel/panel.css'

const LEVELS: NotifyLevel[] = ['all', 'mentions', 'none']
const fail = (e: unknown) => toast.error(errorMessage(e))

/**
 * Chat info panel (opened by the top bar name or the dock). Every 1.4 side-panel tab (Info, Media & files,
 * Starred, Thread) plus every chat action from the 1.4 conversation menu and chat header.
 */
export function ChatInfoSheet({ conv, meId, blocked, staff, onGroupSettings }: { conv: Conversation; meId: number; blocked: boolean; staff: boolean; onGroupSettings: () => void }) {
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

  const actionsBar = (
    <div className="nx-info-actions" data-testid="chat-actions">
      {!conv.isGlobal && (
        <Button variant="secondary" size="sm" icon={<Icon name="pin" size={16} />} onClick={() => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail)}>{conv.pinned ? 'Unpin chat' : 'Pin chat'}</Button>
      )}
      <Button variant="secondary" size="sm" icon={<Icon name="check" size={16} />} disabled={conv.unreadCount === 0 || !conv.lastMessage} onClick={() => void markConversationRead(conv).catch(fail)}>Mark as read</Button>
      <Button variant="secondary" size="sm" icon={<Icon name={conv.muted ? 'bell' : 'bell'} size={16} />} onClick={() => void actions.setMuted(conv.id, !conv.muted).catch(fail)}>{conv.muted ? 'Unmute' : 'Mute'}</Button>
      {(!conv.isGlobal || general) && (
        <Button variant="secondary" size="sm" icon={<ArchiveGlyph size={16} />} onClick={() => void setConversationPrefs(conv.id, { archived: !conv.archived }).catch(fail)}>
          {general ? (conv.archived ? 'Show #general' : 'Hide #general') : conv.archived ? 'Unarchive' : 'Archive'}
        </Button>
      )}
      {(!conv.isGlobal || staff) && <Button variant="secondary" size="sm" icon={<Icon name="sparkle" size={16} />} onClick={openChatTheme}>Chat theme</Button>}
      {isGroup && <Button variant="secondary" size="sm" icon={<Icon name="settings" size={16} />} onClick={onGroupSettings}>Group settings</Button>}
      <div className="nx-info-notify" role="radiogroup" aria-label="Notifications for this chat">
        {LEVELS.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={l === level} className={`nx-chip${l === level ? ' is-on' : ''}`} onClick={() => { if (l !== level) void setNotifyLevel(conv, l).catch(fail) }}>
            {NOTIFY_LABEL[l]}
          </button>
        ))}
      </div>
      {other && <Button variant="danger" size="sm" icon={<Icon name="ban" size={16} />} onClick={() => void toggleBlockUser(other, blocked)}>{blocked ? 'Unblock' : 'Block user'}</Button>}
      {isGroup && <Button variant="danger" size="sm" icon={<Icon name="logout" size={16} />} onClick={() => void leaveGroup(conv, meId).catch(fail)}>Leave group</Button>}
    </div>
  )

  const tabs = [
    { id: 'info', label: 'Info', content: <>{actionsBar}{isGroup && <><AddPeople conv={conv} /><GroupCrew conv={conv} /></>}<InfoTab conv={conv} meId={meId} /></> },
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
