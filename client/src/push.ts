import { req } from './api'

// Web Push client: subscribe/unsubscribe through the service worker, plus the "open this conversation" bridge
// used by notification clicks (service worker message, or a /?c=<id>&m=<id> deep link when the app was closed).

export type PushSupport = 'ok' | 'needs-install' | 'unsupported'

interface PushKey {
  enabled: boolean
  publicKey: string
}

function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1)
}

function isStandalone(): boolean {
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/** Whether this browser can do Web Push. iPhone/iPad only can once the site is added to the Home Screen. */
export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported'
  const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (capable) return 'ok'
  return isIos() && !isStandalone() ? 'needs-install' : 'unsupported'
}

function urlBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

export const fetchPushKey = () => req<PushKey>('GET', '/push/key')

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null
  try {
    return (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.ready)
  } catch {
    return null
  }
}

/** The browser's current push subscription, or null. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null
  try {
    return (await (await registration())?.pushManager.getSubscription()) ?? null
  } catch {
    return null
  }
}

/** Re-sends the stored subscription to the server (keeps the previews flag current). */
export async function syncPushSubscription(sub: PushSubscription, previews: boolean): Promise<void> {
  const json = sub.toJSON()
  await req('POST', '/push/subscribe', { endpoint: json.endpoint, keys: json.keys, previews })
}

/** Asks for permission (must run from a click), subscribes, and registers with the server. Throws a readable Error. */
export async function enablePush(previews: boolean): Promise<void> {
  const key = await fetchPushKey()
  if (!key.enabled) throw new Error('Push notifications are not enabled on this server.')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Notifications are blocked. Allow them for this site in your browser settings.')
  const reg = await registration()
  if (!reg) throw new Error('Push needs the installed app (service worker). Reload and try again.')
  let sub = await reg.pushManager.getSubscription()
  if (sub) {
    // A subscription made with an older key cannot be reused.
    const have = sub.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null
    const want = urlBase64ToBytes(key.publicKey)
    if (have && (have.length !== want.length || have.some((b, i) => b !== want[i]))) {
      await sub.unsubscribe()
      sub = null
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(key.publicKey) })
  await syncPushSubscription(sub, previews)
}

/** Turns push off for this browser: tells the server, then unsubscribes locally. Never throws. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription()
  if (!sub) return
  try {
    await req('DELETE', '/push/subscribe', { endpoint: sub.endpoint })
  } catch {
    // Server unreachable or signed out: the endpoint is cleaned up when the push service reports it gone.
  }
  try {
    await sub.unsubscribe()
  } catch {
    // Already gone.
  }
}

/** Navigates the app to a conversation (and message) through the hash router, which also dispatches sillychat:jump. */
function openFromPush(conversationId: number, messageId?: number | null): void {
  if (!Number.isInteger(conversationId) || conversationId <= 0) return
  const hash = `#c/${conversationId}${messageId && Number.isInteger(messageId) ? `/m/${messageId}` : ''}`
  if (window.location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'))
  else window.location.hash = hash
}

/** Call once before the app mounts: turns /?c=<id>&m=<id> (opened by a notification click) into a #c/<id>/m/<id> route. */
export function consumePushDeepLink(): void {
  try {
    const url = new URL(window.location.href)
    const c = Number(url.searchParams.get('c'))
    if (!Number.isInteger(c) || c <= 0) return
    const m = Number(url.searchParams.get('m'))
    url.searchParams.delete('c')
    url.searchParams.delete('m')
    const hash = `#c/${c}${Number.isInteger(m) && m > 0 ? `/m/${m}` : ''}`
    window.history.replaceState(null, '', `${url.pathname}${url.search}${hash}`)
  } catch {
    // Malformed URL: ignore.
  }
}

/** Call once at startup: handles {type:'open'} messages from the service worker (notification click on a open tab). */
export function initPushBridge(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    const d = event.data as { type?: string; conversationId?: number; messageId?: number | null } | null
    if (d && d.type === 'open' && typeof d.conversationId === 'number') openFromPush(d.conversationId, d.messageId)
  })
}
