import { ErrorBoundary } from '../ErrorBoundary'
import { useCallback, useEffect, useState } from 'react'
import { markFlagsSeen, useFlagBadge } from '../../modstate'
import type { Me } from '../../types'
import '../../admin.css'
import { AuditTab } from './AuditTab'
import { ConversationsTab } from './ConversationsTab'
import { DashboardTab } from './DashboardTab'
import { ModerationTab } from './ModerationTab'
import { SettingsTab } from './SettingsTab'
import { ShieldIcon } from './shared'
import { UsersTab } from './UsersTab'
import { Icon, IconButton } from '../Icon'

export type AdminTab = 'dashboard' | 'users' | 'conversations' | 'moderation' | 'settings' | 'audit'

const TABS: { key: AdminTab; label: string }[] = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'users', label: 'Users' },
  { key: 'conversations', label: 'Conversations' },
  { key: 'moderation', label: 'Moderation' },
  { key: 'settings', label: 'Settings' },
  { key: 'audit', label: 'Audit' },
]

interface AdminConsoleProps {
  me: Me
  onClose: () => void
}

/** Full-screen admin console. State-driven (no route); opened from the sidebar shield button. */
export function AdminConsole({ me, onClose }: AdminConsoleProps) {
  const [tab, setTab] = useState<AdminTab>('dashboard')
  const [focusConversation, setFocusConversation] = useState<number | null>(null)
  const flagBadge = useFlagBadge()

  // Opening the console clears the shield badge.
  useEffect(() => {
    markFlagsSeen()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape closes the innermost layer: a drawer handles its own Escape.
      if (e.key === 'Escape' && !document.querySelector('.admin-drawer')) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const openConversation = useCallback((conversationId: number) => {
    setFocusConversation(conversationId)
    setTab('conversations')
  }, [])
  const consumeFocus = useCallback(() => setFocusConversation(null), [])

  return (
    <div className="admin-overlay" role="dialog" aria-modal="true" aria-label="Admin console" data-testid="admin-console">
      <header className="admin-head">
        <div className="admin-title">
          <span className="admin-title-icon">
            <ShieldIcon size={18} />
          </span>
          <div>
            <h2>Admin console</h2>
            <span className="muted-text admin-title-sub">Signed in as {me.displayName}</span>
          </div>
        </div>
        <IconButton label="Close admin console" testid="admin-close" onClick={onClose}>
          <Icon name="close" />
        </IconButton>
      </header>

      <nav className="admin-tabs" role="tablist" aria-label="Admin sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`admin-tab${tab === t.key ? ' active' : ''}`}
            data-testid={`admin-tab-${t.key}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {t.key === 'moderation' && flagBadge > 0 && <span className="tab-count">{flagBadge > 99 ? '99+' : flagBadge}</span>}
          </button>
        ))}
      </nav>

      <div className="admin-body" role="tabpanel">
        <ErrorBoundary label={`The ${tab} tab`} resetKey={tab}>
          {tab === 'dashboard' && (
            <DashboardTab onTab={setTab} />
          )}
          {tab === 'users' && <UsersTab meId={me.id} />}
          {tab === 'conversations' && <ConversationsTab focusId={focusConversation} onFocusConsumed={consumeFocus} />}
          {tab === 'moderation' && <ModerationTab onOpenConversation={openConversation} />}
          {tab === 'settings' && <SettingsTab />}
          {tab === 'audit' && <AuditTab />}
        </ErrorBoundary>
      </div>
    </div>
  )
}
