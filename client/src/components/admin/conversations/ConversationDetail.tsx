import { useCallback, useRef, useState, type KeyboardEvent } from 'react'
import type { Me } from '../../../types'
import { can, canBase } from '../access'
import { requestSpectate } from '../../../spectate' // ---- spectate ----
import { StatusChip, useLoader } from '../shared'
import { convApi, convTitle, type ConvOverview } from './api'
import { KindBadge } from './ConversationList'
import { OverviewPane } from './OverviewPane'
import { TranscriptPane } from './TranscriptPane'
import { MembersPane } from './MembersPane'
import { MediaPane } from './MediaPane'
import { ModerationPane } from './ModerationPane'
import { SettingsPane } from './SettingsPane'

export type DetailTab = 'overview' | 'transcript' | 'members' | 'media' | 'moderation' | 'settings'
const ALL_TABS: { key: DetailTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'transcript', label: 'Transcript' },
  { key: 'members', label: 'Members' },
  { key: 'media', label: 'Media' },
  { key: 'moderation', label: 'Moderation' },
  { key: 'settings', label: 'Settings' },
]

interface DetailView { conversationId: number; messageId: number | null; tab: DetailTab; reason?: string }

/**
 * One conversation, in tabs. Each tab loads its own data the first time it is opened (and is audited server-side as a
 * view), then stays mounted so switching back is instant. The overview also feeds the header.
 */
export function ConversationDetail({
  me,
  view,
  onBack,
  onDeleted,
  onOpenUser,
  onFilterMember,
}: {
  me: Me
  view: DetailView
  onBack: () => void
  onDeleted: () => void
  onOpenUser?: (userId: number) => void
  onFilterMember: (username: string) => void
}) {
  const id = view.conversationId
  const reason = view.reason
  // Every action on the Settings tab needs manage_settings: without it the tab is not rendered at all.
  const TABS = ALL_TABS.filter((t) => t.key !== 'settings' || can(me, 'manage_settings'))
  const [tab, setTab] = useState<DetailTab>(TABS.some((t) => t.key === view.tab) ? view.tab : 'overview')
  const [visited, setVisited] = useState<Set<DetailTab>>(() => new Set([tab]))
  // A message to centre the transcript on (from the moderation queue, a flag, a media item or a search result).
  const [focus, setFocus] = useState<{ messageId: number | null; nonce: number }>({ messageId: view.messageId, nonce: 0 })
  const overview = useLoader(() => convApi.overview(id, reason), [id, reason])
  const tabRefs = useRef<Partial<Record<DetailTab, HTMLButtonElement | null>>>({})
  const [ovOverride, setOvOverride] = useState<Partial<ConvOverview['conversation']> & { actions?: ConvOverview['actions'] }>({})

  const open = useCallback((next: DetailTab) => {
    setTab(next)
    setVisited((cur) => (cur.has(next) ? cur : new Set(cur).add(next)))
  }, [])
  const jumpTo = useCallback((messageId: number) => {
    setFocus((f) => ({ messageId, nonce: f.nonce + 1 }))
    open('transcript')
  }, [open])

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    let n = -1
    if (e.key === 'ArrowRight') n = (i + 1) % TABS.length
    else if (e.key === 'ArrowLeft') n = (i - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = TABS.length - 1
    if (n < 0) return
    e.preventDefault()
    const key = TABS[n].key
    open(key)
    tabRefs.current[key]?.focus()
  }

  const data = overview.data
  const conv = data ? { ...data.conversation, ...ovOverride } : null
  const actions = ovOverride.actions ?? data?.actions ?? null
  const title = conv ? convTitle(conv) : `Conversation #${id}`

  return (
    <div className="cv-detail" data-testid="admin-conversation-detail">
      <button type="button" className="btn small ghost cv-back" onClick={onBack}>
        ← All conversations
      </button>
      <header className="cv-head">
        <div className="cv-head-main">
          <h3 className="cv-head-title">{title}</h3>
          {conv && <KindBadge kind={conv.kind} />}
          {conv && conv.slowModeSeconds > 0 && <StatusChip tone="neutral">Slow mode {conv.slowModeSeconds}s</StatusChip>}
          {data && data.stats.flagsOpen > 0 && <StatusChip tone="warning"><span aria-hidden="true">⚑ </span>{data.stats.flagsOpen} open flag{data.stats.flagsOpen === 1 ? '' : 's'}</StatusChip>}
        </div>
        {/* ---- spectate ---- only when the viewer holds the permission and the owner's switch allows it */}
        {data?.canSpectate && !data.isMember && can(me, 'spectate_conversations') && (
          <div className="cv-head-actions">
            <button
              type="button"
              className="btn small primary"
              data-testid="admin-conversation-spectate"
              onClick={() => requestSpectate({ conversationId: id, reason })}
            >
              <span className="cv-live-dot" aria-hidden="true" /> Spectate live
            </button>
          </div>
        )}
        {conv && (
          <p className="muted-text cv-head-sub">
            {conv.isGlobal
              ? `Site-wide channel · everyone is a member (${conv.memberCount})`
              : `${conv.memberCount} member${conv.memberCount === 1 ? '' : 's'}: ${conv.members.map((m) => `@${m.username}`).join(', ')}${conv.memberCount > conv.members.length ? ` and ${conv.memberCount - conv.members.length} more` : ''}`}
          </p>
        )}
        <p className="cv-logged" role="note">Every view of this conversation is recorded in the audit log.</p>
      </header>
      {overview.error && <div className="form-error" role="alert">{overview.error}</div>}

      <div className="cv-tabs" role="tablist" aria-label="Conversation details">
        {TABS.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => { tabRefs.current[t.key] = el }}
            id={`cv-tab-${t.key}`}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            aria-controls={`cv-panel-${t.key}`}
            tabIndex={tab === t.key ? 0 : -1}
            className={`cv-tab${tab === t.key ? ' on' : ''}`}
            data-testid={`admin-conversation-tab-${t.key}`}
            onClick={() => open(t.key)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {t.label}
            {t.key === 'moderation' && data && data.stats.flagsOpen > 0 && <span className="tab-count" aria-label={`${data.stats.flagsOpen} open`}>{data.stats.flagsOpen}</span>}
          </button>
        ))}
      </div>

      {TABS.map((t) => (
        <div
          key={t.key}
          id={`cv-panel-${t.key}`}
          role="tabpanel"
          aria-labelledby={`cv-tab-${t.key}`}
          hidden={tab !== t.key}
          className="cv-panel"
          tabIndex={0}
        >
          {visited.has(t.key) && (
            <>
              {t.key === 'overview' && <OverviewPane loader={overview} onOpenUser={onOpenUser} onTab={open} hasTab={(k) => TABS.some((t) => t.key === k)} />}
              {t.key === 'transcript' && (
                <TranscriptPane
                  key={focus.nonce}
                  conversationId={id}
                  messageId={focus.messageId}
                  reason={reason}
                  hideReason={actions ? actions.hideMessages : can(me, 'hide_messages') ? null : 'Needs the Hide messages permission'}
                  deleteReason={actions ? actions.deleteMessages : can(me, 'delete_messages') ? null : 'Needs the Delete messages permission'}
                  onJump={jumpTo}
                />
              )}
              {t.key === 'members' && (
                <MembersPane conversationId={id} canAdd={me.role === 'owner' && conv?.type === 'group' && !conv.isGlobal} reason={reason} me={me} onOpenUser={onOpenUser} onFilterMember={onFilterMember} onDeleted={onDeleted} />
              )}
              {t.key === 'media' && <MediaPane conversationId={id} reason={reason} onJump={jumpTo} canDeleteFiles={can(me, 'view_system') && canBase(me, 'delete_messages')} />}
              {t.key === 'moderation' && <ModerationPane conversationId={id} reason={reason} onJump={jumpTo} onOpenUser={onOpenUser} />}
              {t.key === 'settings' && conv && actions && data && (
                <SettingsPane
                  conversation={conv}
                  actions={actions}
                  deletePhrase={data.deletePhrase}
                  onChanged={(c, a) => setOvOverride((o) => ({ ...o, ...c, actions: a }))}
                  onDeleted={onDeleted}
                />
              )}
              {t.key === 'settings' && !data && !overview.error && <p className="muted-text">Loading…</p>}
            </>
          )}
        </div>
      ))}
    </div>
  )
}
