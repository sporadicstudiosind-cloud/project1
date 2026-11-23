import { useEffect, useState } from 'react'
import './App.css'
import { actions } from './actions'
import { useAppState } from './hooks'
import { startRealtime } from './realtime'
import type { Conversation, Dialog } from './types'
import { AuthPage } from './components/AuthPage'
import { AdminConsole } from './components/admin/AdminConsole'
import { AnnouncementBanner } from './components/moderation/AnnouncementBanner'
import { ChatView } from './components/ChatView'
import { GroupSettings } from './components/GroupSettings'
import { NewDmDialog } from './components/NewDmDialog'
import { NewGroupDialog } from './components/NewGroupDialog'
import { SearchModal } from './components/SearchModal'
import { SettingsModal } from './components/SettingsModal'
import { Sidebar } from './components/Sidebar'

export default function App() {
  const state = useAppState()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const authed = state.me !== null

  useEffect(() => {
    void actions.bootstrap()
  }, [])

  useEffect(() => {
    if (!authed) return
    return startRealtime()
  }, [authed])

  if (state.status === 'loading') {
    return (
      <div className="splash">
        <div className="spinner" />
      </div>
    )
  }

  const me = state.me
  if (!me) return <AuthPage />

  const active: Conversation | undefined =
    state.activeId !== null ? state.conversations[state.activeId] : undefined
  const close = () => setDialog(null)

  return (
    <>
      <div className="app-root">
      <AnnouncementBanner />
      <div className={`app${active ? ' has-active' : ''}`}>
        <Sidebar me={me} onDialog={setDialog} />
        <main className="main">
          {active ? (
            <ChatView
              key={active.id}
              conversation={active}
              me={me}
              onBack={() => void actions.openConversation(null)}
              onGroupSettings={(conversationId) => setDialog({ kind: 'group', conversationId })}
            />
          ) : (
            <div className="empty-main">
              <div className="empty-card">
                <div className="brand-mark brand-lg">S</div>
                <h2>Welcome to SillyChat</h2>
                <p className="muted-text">Pick a conversation from the sidebar, or start a new one.</p>
              </div>
            </div>
          )}
        </main>
      </div>
      </div>

      {dialog?.kind === 'newDm' && <NewDmDialog onClose={close} />}
      {dialog?.kind === 'admin' && <AdminConsole me={me} onClose={close} />}
      {dialog?.kind === 'newGroup' && <NewGroupDialog onClose={close} />}
      {dialog?.kind === 'settings' && <SettingsModal me={me} onClose={close} />}
      {dialog?.kind === 'search' && <SearchModal me={me} onClose={close} />}
      {dialog?.kind === 'group' && (
        <GroupSettings conversationId={dialog.conversationId} me={me} onClose={close} />
      )}
    </>
  )
}
