import { useServerMeta } from './meta'
import './shell.css'

interface MaintenanceScreenProps {
  message: string
  retrying: boolean
  /** Set after a retry found the server still in maintenance. */
  stillDown: boolean
  onRetry: () => void
  onLogout: () => void
}

/** Full-page notice shown to signed-in non-admins while maintenance mode is on. */
export function MaintenanceScreen({ message, retrying, stillDown, onRetry, onLogout }: MaintenanceScreenProps) {
  const { appName } = useServerMeta()
  return (
    <div className="maint-screen" data-testid="maintenance-screen">
      <div className="maint-card">
        <div className="brand-mark brand-lg" aria-hidden="true">
          {appName.charAt(0).toUpperCase()}
        </div>
        <h1>{appName} is under maintenance</h1>
        <p className="maint-message" role="status" data-testid="maintenance-message">
          {message}
        </p>
        {stillDown && (
          <p className="form-error" role="alert">
            Still under maintenance. Try again in a few minutes.
          </p>
        )}
        <div className="maint-actions">
          <button type="button" className="btn primary" data-testid="maintenance-retry" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Checking...' : 'Try again'}
          </button>
          <button type="button" className="btn ghost" onClick={onLogout}>
            Log out
          </button>
        </div>
      </div>
    </div>
  )
}
