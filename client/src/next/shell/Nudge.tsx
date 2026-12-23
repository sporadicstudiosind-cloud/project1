import { useEffect, useState } from 'react'
import { errorMessage } from '../../api'
import { memberName, otherMember } from '../../conv'
import { getNotifSettings } from '../../notifications/settings'
import { currentSubscription, enablePush, fetchPushKey, pushSupport } from '../../push'
import { usePwaInstall } from '../../pwa'
import type { Conversation } from '../../types'
import { toast } from '../../ui'
import { Button, Icon } from '../../ds'
import './invite.css'

/* Turning notifications on. The browser's own question is only ever asked after a tap on our button, because a "Block"
   there is close to permanent. "Not now" waits 3 days, then a week, then a month, then we stop asking. */
const KEY = 'sc-push-snooze'
const WAIT_DAYS = [3, 7, 30]
const pageStart = Date.now()
function snoozed(): boolean {
  try { const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { n: number; until: number } | null; return !!s && (s.n > WAIT_DAYS.length || s.until > Date.now()) } catch { return false }
}
function snooze() {
  try {
    const n = ((JSON.parse(localStorage.getItem(KEY) ?? 'null') as { n: number } | null)?.n ?? 0) + 1
    localStorage.setItem(KEY, JSON.stringify({ n, until: Date.now() + (WAIT_DAYS[n - 1] ?? 0) * 86_400_000 }))
  } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(CHANGED))
}
const CHANGED = 'sillychat:push-nudge'

let keyOn: Promise<boolean> | null = null
/** 'ask' = we can turn it on now; 'install' = iPhone, needs the Home Screen first; null = nothing to offer. */
async function wanted(): Promise<'ask' | 'install' | null> {
  if (snoozed()) return null
  const support = pushSupport()
  if (support === 'needs-install') return 'install'
  if (support !== 'ok' || Notification.permission === 'denied' || (await currentSubscription())) return null
  keyOn ??= fetchPushKey().then((k) => k.enabled, () => { keyOn = null; return false })
  return (await keyOn) ? 'ask' : null
}
export function usePushNudge(active = true) {
  const [kind, setKind] = useState<'ask' | 'install' | null>(null)
  useEffect(() => {
    if (!active) return
    let on = true
    const check = () => void wanted().then((k) => { if (on) setKind(k) }, () => undefined)
    check(); window.addEventListener(CHANGED, check)
    return () => { on = false; window.removeEventListener(CHANGED, check) }
  }, [active])
  return kind
}

function TurnOn({ onDone }: { onDone?: () => void }) {
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try { await enablePush(getNotifSettings().previews); toast.success('Notifications are on for this device'); onDone?.() }
    catch (e) { toast.error(errorMessage(e)) }
    finally { setBusy(false); window.dispatchEvent(new Event(CHANGED)) }
  }
  return <Button size="sm" loading={busy} data-testid="push-card-on" onClick={() => void go()}>Turn on</Button>
}

/** Home card. */
export function PushCard({ kind }: { kind: 'ask' | 'install' }) {
  return (
    <section className="nx-inv-card" data-testid="push-card">
      <Icon name="bell" size={22} />
      <div className="nx-inv-card-text"><strong>Know when someone messages you</strong><span>{kind === 'install' ? 'Tap Share, then Add to Home Screen. Open SillyChat from there and turn on notifications.' : 'Get a notification on this device even when SillyChat is closed.'}</span></div>
      {kind === 'ask' && <TurnOn />}
      <button type="button" className="nx-inv-x" aria-label="Not now" onClick={snooze}><Icon name="close" size={16} /></button>
    </section>
  )
}

/** In a chat, right after you send something: the moment you care about hearing back. Then, once on, offers the app. */
export function ChatNudge({ conv, meId }: { conv: Conversation; meId: number }) {
  const last = conv.lastMessage
  const sent = !conv.isGlobal && last?.userId === meId && last.createdAt > pageStart
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (sent) setArmed(true) }, [sent])
  const kind = usePushNudge(armed)
  const [justOn, setJustOn] = useState(false)
  const { canInstall, promptInstall } = usePwaInstall()
  if (justOn && canInstall) return (
    <div className="nx-nudge" data-testid="install-nudge">
      <Icon name="check" size={18} /><span className="nx-nudge-text">Notifications are on. Want SillyChat as its own app?</span>
      <Button size="sm" onClick={() => void promptInstall().finally(() => setJustOn(false))}>Install</Button>
      <button type="button" className="nx-inv-x" aria-label="No thanks" onClick={() => setJustOn(false)}><Icon name="close" size={16} /></button>
    </div>
  )
  if (!armed || kind !== 'ask') return null
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  return (
    <div className="nx-nudge" data-testid="push-nudge">
      <Icon name="bell" size={18} /><span className="nx-nudge-text">Get notified when {other ? memberName(other) : 'someone'} replies, even with SillyChat closed.</span>
      <TurnOn onDone={() => setJustOn(true)} />
      <button type="button" className="nx-inv-x" aria-label="Not now" onClick={snooze}><Icon name="close" size={16} /></button>
    </div>
  )
}
