import { useEffect } from 'react'
import { toast } from '../ui'
import { markConversationRead, recordNotif } from '../notifcenter'

export interface Ping {
  conversationId: number
  messageId: number
  title: string
  /** Group chats: who sent it. */
  sender: string | null
  preview: string
  mention: boolean
  color: string
  avatarUrl: string | null
  avatarName: string
  onOpen: () => void
}

const group = (conversationId: number) => `conv-${conversationId}`

/** A new message in another chat: one toast per chat (with a counter) at the top, plus a Notification Center entry. */
export function pushPing(p: Ping) {
  const message = p.sender ? `${p.sender}: ${p.preview}` : p.preview
  toast.message({
    group: group(p.conversationId),
    title: p.mention ? `${p.title} · mentioned you` : p.title,
    message,
    avatar: { name: p.avatarName, color: p.color, url: p.avatarUrl },
    onOpen: p.onOpen,
    emphasis: p.mention,
    testid: 'in-app-ping',
  })
  recordNotif({
    kind: p.mention ? 'mention' : 'message',
    title: p.title,
    body: message,
    conversationId: p.conversationId,
    messageId: p.messageId,
    group: group(p.conversationId),
  })
}

/** Clears pings for a chat the user just opened. */
export function clearPingsFor(conversationId: number) {
  toast.dismissGroup(group(conversationId))
  markConversationRead(conversationId)
}

/** Mount once: opening a chat clears its toasts and marks its notifications read. */
export function InAppPings({ activeId }: { activeId: number | null }) {
  useEffect(() => {
    if (activeId != null) clearPingsFor(activeId)
  }, [activeId])
  return null
}
