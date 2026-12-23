import { useEffect, useState } from 'react'
import { requestNotificationPermission } from '../../notify'
import { isValidTime, playTestSound, setNotifSettings, useNotifSettings } from '../../notifications/settings'
import { hasReferrals, hasShop, loadReferrals, openCredits, useReferrals } from '../../invite'
import { PAID_TONES, SOUND_TONES } from '../../notifications/sound'
import { toast } from '../../ui'
import { currentSubscription, disablePush, enablePush, fetchPushKey, pushSupport, syncPushSubscription } from '../../push'
import { errorMessage } from '../../api'
import { KeywordAlerts } from './KeywordAlerts' // ---- emoji ----

type Permission = NotificationPermission | 'unsupported'

function readPermission(): Permission {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

function formatVolume(v: number): string {
  return `${Math.round(v * 100)}%`
}

/** Web Push toggle: notifications while the site is closed. */
function PushToggle({ previews }: { previews: boolean }) {
  const support = pushSupport()
  const [serverOn, setServerOn] = useState<boolean | null>(null)
  const [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const permission = readPermission()

  useEffect(() => {
    if (support !== 'ok') return
    let alive = true
    void fetchPushKey()
      .then((k) => alive && setServerOn(k.enabled))
      .catch(() => alive && setServerOn(false))
    void currentSubscription().then((sub) => alive && setOn(!!sub && Notification.permission === 'granted'))
    return () => {
      alive = false
    }
  }, [support])

  // Keep the server's previews flag in step with the "Show message text" setting.
  useEffect(() => {
    if (!on) return
    void currentSubscription().then((sub) => (sub ? syncPushSubscription(sub, previews) : undefined)).catch(() => {})
  }, [on, previews])

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      if (next) {
        await enablePush(previews)
        setOn(true)
      } else {
        await disablePush()
        setOn(false)
      }
    } catch (err) {
      toast.error(errorMessage(err))
      setOn(!!(await currentSubscription()))
    } finally {
      setBusy(false)
    }
  }

  let hint = 'Get notified about new messages even when SillyChat is closed.'
  if (support === 'needs-install') hint = 'Add SillyChat to your Home Screen first, then turn this on.'
  else if (support === 'unsupported') hint = 'Push notifications are not supported in this browser.'
  else if (serverOn === false) hint = 'Push notifications are not enabled on this server.'
  else if (permission === 'denied') hint = "Notifications are blocked. Allow them for this site in your browser's settings, then try again."
  const disabled = busy || support !== 'ok' || serverOn !== true || (permission === 'denied' && !on)

  return (
    <>
      <label className="toggle-row">
        <input
          type="checkbox"
          data-testid="settings-push"
          checked={on}
          disabled={disabled}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span>Push notifications</span>
      </label>
      <span className="field-hint" data-testid="settings-push-hint">{hint}</span>
    </>
  )
}

/** Notification preferences. Stored per browser by notifications/settings.ts. */
export function NotificationsSection() {
  const s = useNotifSettings()
  const wallet = useReferrals() // bought sounds
  useEffect(() => { if (hasShop() && !hasReferrals()) void loadReferrals().catch(() => undefined) }, [])
  const [permission, setPermission] = useState<Permission>(readPermission)
  const [pushSeq, setPushSeq] = useState(0)

  const askForPermission = async () => {
    // One tap does both: pop-ups while open, and notifications while SillyChat is closed (where supported).
    try { if (pushSupport() === 'ok' && (await fetchPushKey()).enabled) { await enablePush(s.previews); setPushSeq((n) => n + 1); toast.success('Notifications are on for this device') } else await requestNotificationPermission() }
    catch (e) { toast.error(errorMessage(e)) }
    setPermission(readPermission())
  }

  const testSound = () => {
    if (!playTestSound()) toast.info('Sound is not available in this browser.')
  }

  const setDnd = (patch: { enabled?: boolean; from?: string; to?: string }) => setNotifSettings({ dnd: patch })

  return (
    <div className="settings-section-body">
      <h3 className="settings-h">Notifications</h3>

      <div className="settings-block">
        <h4 className="settings-h2">Desktop notifications</h4>
        <div className="row-between-wrap">
          <span data-testid="settings-notif-permission" data-state={permission}>
            {permission === 'granted' && 'Allowed by your browser.'}
            {permission === 'default' && 'Not allowed yet.'}
            {permission === 'denied' && 'Blocked by your browser.'}
            {permission === 'unsupported' && 'Not supported in this browser.'}
          </span>
          {permission === 'default' && (
            <button type="button" className="btn small" data-testid="settings-notif-request" onClick={() => void askForPermission()}>
              Turn on notifications
            </button>
          )}
        </div>
        {permission === 'denied' && (
          <span className="field-hint">To unblock: click the icon at the left of the address bar, find Notifications, choose Allow, then reload this page.</span>
        )}
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-notif-inapp"
            checked={s.inApp}
            onChange={(e) => setNotifSettings({ inApp: e.target.checked })}
          />
          <span>Pop up new messages from other chats while SillyChat is open</span>
        </label>
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-notif-desktop"
            checked={s.desktop}
            disabled={permission !== 'granted' && permission !== 'default'}
            onChange={(e) => setNotifSettings({ desktop: e.target.checked })}
          />
          <span>Show desktop notifications when SillyChat is in the background</span>
        </label>
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-notif-previews"
            checked={s.previews}
            onChange={(e) => setNotifSettings({ previews: e.target.checked })}
          />
          <span>Show message text in notifications</span>
        </label>
        <span className="field-hint">When off, notifications say "New message" instead of showing what was sent.</span>
        <PushToggle key={pushSeq} previews={s.previews} />
      </div>

      <div className="settings-block">
        <h4 className="settings-h2">Sound</h4>
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-notif-sound"
            checked={s.sound}
            onChange={(e) => setNotifSettings({ sound: e.target.checked })}
          />
          <span>Play a sound for new messages (also applies to push notifications)</span>
        </label>
        <div className="field" role="radiogroup" aria-label="Notification sound" style={{ marginBottom: 8 }}>
          <span className="label">Sound</span>
          <div className="tone-picker">
            {[...SOUND_TONES, ...PAID_TONES.filter((t) => s.tone === t.id || wallet?.items.some((i) => i.kind === 'sound' && i.id === t.id && i.owned))].map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={s.tone === t.id}
                className={`tone-chip${s.tone === t.id ? ' is-on' : ''}`}
                data-testid={`settings-notif-tone-${t.id}`}
                disabled={!s.sound}
                onClick={() => { setNotifSettings({ tone: t.id }); playTestSound() }}
              >
                {t.label}
              </button>
            ))}
            {hasShop() && <button type="button" className="tone-chip" data-testid="settings-more-sounds" onClick={() => openCredits('shop')}>More in the shop</button>}
          </div>
        </div>
        <div className="settings-row">
          <label className="field grow">
            <span className="label">Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              data-testid="settings-notif-volume"
              disabled={!s.sound}
              value={s.volume}
              aria-valuetext={formatVolume(s.volume)}
              onChange={(e) => setNotifSettings({ volume: Number(e.target.value) })}
            />
          </label>
          <span className="volume-readout muted-text" aria-hidden="true">
            {formatVolume(s.volume)}
          </span>
          <button type="button" className="btn small" data-testid="settings-notif-test-sound" onClick={testSound}>
            Test sound
          </button>
        </div>
      </div>

      <div className="settings-block">
        <h4 className="settings-h2">Mentions</h4>
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-notif-mentions-only"
            checked={s.mentionsOnlyGlobal}
            onChange={(e) => setNotifSettings({ mentionsOnlyGlobal: e.target.checked })}
          />
          <span>Only notify me about mentions, in every conversation</span>
        </label>
        <span className="field-hint">
          Each conversation can also have its own level: all messages, mentions only, or off. Off silences mentions too.
        </span>
      </div>

      <KeywordAlerts /> {/* ---- emoji ---- */}

      <div className="settings-block">
        <h4 className="settings-h2">Quiet hours</h4>
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-dnd-enabled"
            checked={s.dnd.enabled}
            onChange={(e) => setDnd({ enabled: e.target.checked })}
          />
          <span>Silence notifications on a schedule</span>
        </label>
        <div className="settings-row">
          <label className="field">
            <span className="label">From</span>
            <input
              type="time"
              className="input"
              data-testid="settings-dnd-from"
              disabled={!s.dnd.enabled}
              value={s.dnd.from}
              onChange={(e) => {
                if (isValidTime(e.target.value)) setDnd({ from: e.target.value })
              }}
            />
          </label>
          <label className="field">
            <span className="label">To</span>
            <input
              type="time"
              className="input"
              data-testid="settings-dnd-to"
              disabled={!s.dnd.enabled}
              value={s.dnd.to}
              onChange={(e) => {
                if (isValidTime(e.target.value)) setDnd({ to: e.target.value })
              }}
            />
          </label>
        </div>
        <span className="field-hint">
          During these hours (your local time), messages arrive without sounds or desktop notifications. A window can
          cross midnight.
        </span>
      </div>
    </div>
  )
}
