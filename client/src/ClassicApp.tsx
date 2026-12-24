import { actions } from './actions'
import { setSidebarCollapsed, useSidebarCollapsed } from './sidebarCollapse'
import { stopSpectate } from './spectate'
import type { Conversation, Dialog, Me } from './types'
import { AdminConsole } from './components/admin/AdminConsole'
import { AnnouncementsDialog } from './components/announce/AnnouncementsDialog'
import { ChatView } from './components/ChatView'
import { DiscoverDialog } from './components/DiscoverDialog'
import { GroupSettings } from './components/GroupSettings'
import { AnnouncementBanner } from './components/moderation/AnnouncementBanner'
import { NewDmDialog } from './components/NewDmDialog'
import { NewGroupDialog } from './components/NewGroupDialog'
import { ProfileCard } from './components/panel/ProfileCard'
import { ProfileLayer } from './components/panel/ProfileLayer'
import { SavedDialog } from './components/SavedDialog'
import { SearchModal } from './components/SearchModal'
import { QuickSwitcher } from './components/shell/QuickSwitcher'
import { ShortcutsHelp } from './components/shell/ShortcutsHelp'
import { WelcomePanel } from './components/shell/WelcomePanel'
import { Sidebar } from './components/Sidebar'
import { ViewAsBanner } from './components/ViewAsBanner'

interface SignedInProps {
  me: Me
  dialog: Dialog | null
  openDialog: (dialog: Dialog) => void
  onClose: () => void
  switcherOpen: boolean
  setSwitcherOpen: (open: boolean) => void
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  active: Conversation | undefined
  /** ---- spectate ---- a conversation watched read-only; shown instead of the active chat */
  spectating: Conversation | undefined
  appName: string
  welcomeMessage: string
}

/** The signed-in screen of the classic 1.4 look (?next=0). */
export default function ClassicApp({
  me,
  dialog,
  openDialog,
  onClose,
  switcherOpen,
  setSwitcherOpen,
  helpOpen,
  setHelpOpen,
  active,
  spectating,
  appName,
  welcomeMessage,
}: SignedInProps) {
  const sidebarCollapsed = useSidebarCollapsed()
  return (
    <>
      <div className="app-root">
        <AnnouncementBanner />
        <ViewAsBanner />
        <div className={`app${active || spectating ? ' has-active' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
          <Sidebar me={me} onDialog={openDialog} />
          {sidebarCollapsed && (
            <button type="button" className="sidebar-reopen" data-testid="sidebar-expand" aria-label="Show sidebar" title="Show sidebar (Ctrl+B)" onClick={() => setSidebarCollapsed(false)}>
              <span aria-hidden="true">›</span>
            </button>
          )}
          <main className="main">
            {spectating ? (
              <ChatView
                key={`spectate-${spectating.id}`}
                conversation={spectating}
                me={me}
                onBack={stopSpectate}
                onGroupSettings={() => {}}
                spectate
              />
            ) : active ? (
              <ChatView
                key={active.id}
                conversation={active}
                me={me}
                onBack={() => void actions.openConversation(null)}
                onGroupSettings={(conversationId) => openDialog({ kind: 'group', conversationId })}
              />
            ) : (
              <WelcomePanel
                appName={appName}
                welcomeMessage={welcomeMessage}
                onNewDm={() => openDialog({ kind: 'newDm' })}
                onNewGroup={() => openDialog({ kind: 'newGroup' })}
                onSwitcher={() => setSwitcherOpen(true)}
                onShortcuts={() => setHelpOpen(true)}
              />
            )}
          </main>
        </div>
      </div>

      {dialog?.kind === 'newDm' && <NewDmDialog onClose={onClose} />}
      {dialog?.kind === 'discover' && <DiscoverDialog onClose={onClose} />}
      {dialog?.kind === 'admin' && <AdminConsole me={me} onClose={onClose} initialUserId={dialog.userId} />}
      {dialog?.kind === 'newGroup' && <NewGroupDialog onClose={onClose} />}
      {dialog?.kind === 'search' && <SearchModal me={me} onClose={onClose} />}
      {dialog?.kind === 'saved' && <SavedDialog me={me} onClose={onClose} />}
      {dialog?.kind === 'announcements' && <AnnouncementsDialog me={me} onClose={onClose} />}
      {dialog?.kind === 'group' && (
        <GroupSettings conversationId={dialog.conversationId} me={me} onClose={onClose} />
      )}
      {/* The one profile popover layer: every UserLink anywhere in the app opens its card here. */}
      <ProfileLayer card={ProfileCard} />
      {switcherOpen && <QuickSwitcher me={me} onClose={() => setSwitcherOpen(false)} />}
      {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
    </>
  )
}
