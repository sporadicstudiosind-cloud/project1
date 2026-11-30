import './shell.css'

/** Full-page notice shown when the server says this device has been blocked (device ban). No way around it here. */
export function DeviceBlockedScreen({ message }: { message: string }) {
  return (
    <div className="maint-screen" data-testid="device-blocked-screen">
      <div className="maint-card" role="alert">
        <div className="brand-mark brand-lg" aria-hidden="true">
          !
        </div>
        <h1>Device blocked</h1>
        <p className="maint-message" data-testid="device-blocked-message">
          {message}
        </p>
        <p className="maint-message">
          This happens after repeated attempts to get around a ban. If you think this is a mistake, contact the site
          owner.
        </p>
      </div>
    </div>
  )
}
