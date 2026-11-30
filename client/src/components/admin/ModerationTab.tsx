import type { Me } from '../../types'
import { ModQueue } from './queue/ModQueue'

// The "Mod queue" section. The unified queue (reports, AI, word-filter and image flags, name holds) lives in
// queue/ModQueue.tsx; this wrapper keeps the section's import path stable.
export { sourceLabel } from './queue/ModQueue'

export function ModerationTab({
  me,
  onOpenConversation,
  onOpenUser,
}: {
  me: Me
  /** Omitted when the account cannot open Conversations: "Open chat" is then not rendered. */
  onOpenConversation?: (conversationId: number) => void
  onOpenUser?: (userId: number) => void
}) {
  return <ModQueue me={me} onOpenConversation={onOpenConversation} onOpenUser={onOpenUser} />
}
