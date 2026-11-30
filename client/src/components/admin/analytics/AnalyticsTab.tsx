import { useEffect, useState } from 'react'
import type { Me } from '../../../types'
import { can } from '../access'
import { OverviewView } from './OverviewView'
import { ConversationsView } from './ConversationsView'
import { PeopleView } from './PeopleView'
import './analytics.css'

export type AnalyticsView = 'overview' | 'conversations' | 'people'
export interface AnalyticsFocus { view: 'people' | 'conversations'; id: number }
const VIEWS: { key: AnalyticsView; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'conversations', label: 'Conversations' },
  { key: 'people', label: 'People' },
]

/** Owner-only safety and review analytics: site overview, per-conversation and per-person pages. */
export function AnalyticsTab({ me, focus, onFocusConsumed }: { me: Me; focus: AnalyticsFocus | null; onFocusConsumed: () => void }) {
  const [view, setView] = useState<AnalyticsView>(focus?.view ?? 'overview')
  const [userId, setUserId] = useState<number | null>(focus?.view === 'people' ? focus.id : null)
  const [convId, setConvId] = useState<number | null>(focus?.view === 'conversations' ? focus.id : null)
  useEffect(() => {
    if (!focus) return
    if (focus.view === 'people') setUserId(focus.id)
    else setConvId(focus.id)
    setView(focus.view)
    onFocusConsumed()
  }, [focus, onFocusConsumed])
  // Same gate as the server (view_analytics, owner by default): render nothing, not a placeholder, without it.
  if (!can(me, 'view_analytics')) return null
  const openUser = (id: number) => { setUserId(id); setView('people') }
  const openConversation = (id: number) => { setConvId(id); setView('conversations') }
  return (
    <div className="an" data-testid="admin-analytics">
      <div className="an-subnav" role="tablist" aria-label="Analytics views">
        {VIEWS.map((v) => (
          <button key={v.key} type="button" role="tab" aria-selected={view === v.key} className={view === v.key ? 'on' : ''} data-testid={`analytics-tab-${v.key}`} onClick={() => setView(v.key)}>
            {v.label}
          </button>
        ))}
      </div>
      {view === 'overview' && <OverviewView onOpenUser={openUser} onOpenConversation={openConversation} />}
      {view === 'conversations' && <ConversationsView convId={convId} onSelect={setConvId} onOpenUser={openUser} />}
      {view === 'people' && <PeopleView userId={userId} onSelect={setUserId} onOpenConversation={openConversation} />}
    </div>
  )
}
