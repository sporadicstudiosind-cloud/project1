import { useCallback, useEffect, useRef, useState } from 'react'
import type { Me } from '../../types'
// ---- v4:CLIENT-ADMIN imports ----
import { can, useSafety } from './access'
import { requestSpectate } from '../../spectate' // ---- spectate ----
import { askReason } from './shared'
// ---- end v4:CLIENT-ADMIN imports ----
import { takeTranscriptFocus } from './ux2/transcriptFocus'
import { DEFAULT_FILTERS, type ConvFilters } from './conversations/api'
import { ConversationList } from './conversations/ConversationList'
import { ConversationDetail, type DetailTab } from './conversations/ConversationDetail'
import './ux2/ux2.css'
import './analytics/analytics.css'
import './conversations/conversations.css'

/** What the detail view shows: a conversation, the tab it opens on, and an optional message to centre on. */
export interface View {
  conversationId: number
  messageId: number | null
  tab: DetailTab
  /** Changes on every selection so re-opening the same conversation remounts the detail. */
  nonce: number
  /** v4: the reason given to open this conversation (sent with every detail request when required). */
  reason?: string
}

// The list's filters survive leaving the section and coming back (the console has no URL routing, so module state
// is the "remembered" state; it lasts for the browser session and is never written to storage).
let savedFilters: ConvFilters = DEFAULT_FILTERS

export function ConversationsTab({
  me,
  focusId,
  onFocusConsumed,
  onOpenUser,
}: {
  me: Me
  focusId: number | null
  onFocusConsumed: () => void
  /** Opens the user's admin drawer (Users section). */
  onOpenUser?: (userId: number) => void
}) {
  const [filters, setFiltersState] = useState<ConvFilters>(savedFilters)
  const [view, setView] = useState<View | null>(null)
  const nonce = useRef(0)
  // ---- v4:CLIENT-ADMIN ----
  const policy = useSafety()
  // ---- end v4:CLIENT-ADMIN ----

  const setFilters = useCallback((next: ConvFilters) => {
    savedFilters = next
    setFiltersState(next)
  }, [])

  // ---- v4:CLIENT-ADMIN ----
  /** Opens a conversation. With safety_transcript_reason on, the admin first states why (kept in the audit log). */
  const openView = async (conversationId: number, messageId: number | null, tab: DetailTab) => {
    let reason: string | undefined
    if (policy.transcriptReason) {
      const entered = await askReason({ title: 'Why are you opening this conversation?', confirmLabel: 'Open conversation', required: true })
      if (entered === null) return
      reason = entered
    }
    nonce.current += 1
    setView({ conversationId, messageId, tab, nonce: nonce.current, reason })
  }
  // ---- end v4:CLIENT-ADMIN ----

  /** ---- spectate ---- from a list row: the same reason rule as opening the detail, then the live view. */
  const spectate = async (conversationId: number) => {
    let reason: string | undefined
    if (policy.transcriptReason) {
      const entered = await askReason({ title: 'Why are you watching this conversation?', confirmLabel: 'Spectate live', required: true })
      if (entered === null) return
      reason = entered
    }
    requestSpectate({ conversationId, reason })
  }

  // Jumping here from the moderation queue opens that conversation's transcript, centred on the flagged message.
  useEffect(() => {
    if (focusId === null) return
    const messageId = takeTranscriptFocus(focusId)
    onFocusConsumed()
    void openView(focusId, messageId, messageId ? 'transcript' : 'overview')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, onFocusConsumed])

  if (view) {
    return (
      <ConversationDetail
        key={`${view.conversationId}:${view.nonce}`}
        me={me}
        view={view}
        onBack={() => setView(null)}
        onDeleted={() => setView(null)}
        onOpenUser={onOpenUser}
        onFilterMember={(username) => {
          setFilters({ ...DEFAULT_FILTERS, member: username })
          setView(null)
        }}
      />
    )
  }
  return (
    <ConversationList
      filters={filters}
      onFilters={setFilters}
      onOpen={(id) => void openView(id, null, 'overview')}
      onSpectate={can(me, 'spectate_conversations') ? (id) => void spectate(id) : undefined}
    />
  )
}
