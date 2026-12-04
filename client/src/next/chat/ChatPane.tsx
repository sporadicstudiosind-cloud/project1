// TEMPORARY: owned by the chat agent, who replaces this file. Renders 1.4's conversation view for an id.
import { actions } from '../../actions'
import { ChatView } from '../../components/ChatView'
import { useAppState } from '../../hooks'
import { stopSpectate } from '../../spectate'

export function ChatPane({ conversationId }: { conversationId: number }) {
  const state = useAppState()
  const me = state.me
  const spectating = state.spectate?.conversation.id === conversationId ? state.spectate.conversation : undefined
  const conv = spectating ?? state.conversations[conversationId]
  if (!me || !conv) return null
  return (
    <ChatView
      key={`${spectating ? 's' : 'c'}${conv.id}`}
      conversation={conv}
      me={me}
      spectate={!!spectating}
      onBack={spectating ? stopSpectate : () => void actions.openConversation(null)}
      onGroupSettings={() => {}}
    />
  )
}
export default ChatPane
