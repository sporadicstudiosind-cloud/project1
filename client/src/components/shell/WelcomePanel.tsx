import { usePwaInstall } from '../../pwa'
import { MOD_KEY } from './useGlobalShortcuts'
import './shell.css'

interface WelcomePanelProps {
  appName: string
  /** Admin-set welcome text from /api/meta; a default line when empty. */
  welcomeMessage: string
  onNewDm: () => void
  onNewGroup: () => void
  onSwitcher: () => void
  onShortcuts: () => void
}

/** Shown in the main panel when no conversation is open. */
export function WelcomePanel({
  appName,
  welcomeMessage,
  onNewDm,
  onNewGroup,
  onSwitcher,
  onShortcuts,
}: WelcomePanelProps) {
  const { canInstall, promptInstall } = usePwaInstall()
  return (
    <div className="empty-main">
      <div className="empty-card welcome" data-testid="welcome-panel">
        <div className="brand-mark brand-lg" aria-hidden="true">
          {appName.charAt(0).toUpperCase()}
        </div>
        <h2>Welcome to {appName}</h2>
        <p className="muted-text welcome-message">
          {welcomeMessage || 'Pick a conversation from the sidebar, or start a new one.'}
        </p>
        <div className="welcome-actions">
          <button type="button" className="btn primary" data-testid="welcome-new-dm" onClick={onNewDm}>
            New direct message
          </button>
          <button type="button" className="btn" data-testid="welcome-new-group" onClick={onNewGroup}>
            New group
          </button>
          {canInstall && (
            <button type="button" className="btn ghost" data-testid="welcome-install" onClick={() => void promptInstall()}>
              Install app
            </button>
          )}
        </div>
        <ul className="welcome-tips">
          <li>
            <button type="button" className="link-btn" onClick={onSwitcher}>
              <kbd className="sc-kbd">{MOD_KEY}</kbd> <kbd className="sc-kbd">K</kbd> jump to any chat
            </button>
          </li>
          <li>
            <button type="button" className="link-btn" onClick={onShortcuts}>
              <kbd className="sc-kbd">?</kbd> see all keyboard shortcuts
            </button>
          </li>
        </ul>
      </div>
    </div>
  )
}
