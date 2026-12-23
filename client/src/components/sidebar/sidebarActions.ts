import { actions } from '../../actions'
import { api, req } from '../../api'
import { toast } from '../../ui'
import { store } from '../../store'
import type { Conversation, NotifyLevel } from '../../types'

/** Sets the viewer's notification level. Optimistic; reverted when the server refuses. */
export async function setNotifyLevel(conv: Conversation, level: NotifyLevel): Promise<void> {
  const prev = store.getState().conversations[conv.id] ?? conv
  store.dispatch({ type: 'upsertConversation', conversation: { ...prev, notify: level, muted: level === 'none' } })
  try {
    await api.setNotify(conv.id, level)
  } catch (err) {
    store.dispatch({ type: 'upsertConversation', conversation: prev })
    throw err
  }
}

/** Marks the whole conversation read by moving the read pointer to its newest message. */
/** Puts the unread badge back as a reminder. Leaves the chat first, because an open chat marks itself read. */
export async function markUnread(conv: Conversation): Promise<void> {
  if (store.getState().activeId === conv.id) await actions.openConversation(null)
  const { conversation } = await req<{ conversation: Conversation }>('POST', `/conversations/${conv.id}/unread`)
  actions.upsertConversation(conversation)
  if (conversation.unreadCount === 0) toast.info('Nothing here from anyone else yet, so there is nothing to mark.')
}

export async function markConversationRead(conv: Conversation): Promise<void> {
  const last = conv.lastMessage
  if (!last) return
  await api.markRead(conv.id, last.id)
  const current = store.getState().conversations[conv.id] ?? conv
  store.dispatch({ type: 'upsertConversation', conversation: { ...current, unreadCount: 0 } })
}
