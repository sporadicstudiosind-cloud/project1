import { removeNotifs } from './notifcenter'
import { useSyncExternalStore } from 'react'
import { toast } from './ui'

// PWA plumbing: service-worker registration (production only), update prompt, and the install prompt hook.

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable'

let deferredInstall: BeforeInstallPromptEvent | null = null
let installListenersAttached = false
let updateToastShown = false
const installListeners = new Set<() => void>()

function notifyInstall(): void {
  for (const listener of installListeners) listener()
}

function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

function attachInstallListeners(): void {
  if (installListenersAttached || typeof window === 'undefined') return
  installListenersAttached = true
  window.addEventListener('beforeinstallprompt', (event) => {
    // Keep the event so our own button can trigger the prompt later, instead of the browser's mini-infobar.
    event.preventDefault()
    deferredInstall = event as BeforeInstallPromptEvent
    notifyInstall()
  })
  window.addEventListener('appinstalled', () => {
    deferredInstall = null
    notifyInstall()
  })
}

/**
 * The new version can finish installing just after a reload, while this page already runs it. Only offer a reload
 * when the latest index.html points at a different app bundle than the one this page loaded.
 */
async function maybeShowUpdate(): Promise<void> {
  try {
    const current = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src')
    const html = await (await fetch('/index.html', { cache: 'no-store' })).text()
    const latest = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1] ?? /<script[^>]+src="([^"]+)"[^>]+type="module"/.exec(html)?.[1]
    if (current && latest && current === latest) return // already up to date
  } catch {
    // Can't tell: offer the reload, which is harmless.
  }
  showUpdateToast()
}

function showUpdateToast(): void {
  if (updateToastShown) return
  updateToastShown = true
  toast.action('Reload to get the latest SillyChat.', {
    title: 'Update available',
    label: 'Reload',
    duration: 0,
    notify: 'update',
    onClick: () => window.location.reload(),
  })
}

function isSecureOrigin(): boolean {
  const { protocol, hostname } = window.location
  return protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * Call once at startup (main.tsx). Installs the install-prompt listener in every build. Registers the service
 * worker only in production builds served over https or localhost.
 */
export function registerPwa(): void {
  // A fresh page load runs the newest version, so any "Update available" notice is done: drop it.
  removeNotifs('update')
  attachInstallListeners()
  if (!import.meta.env.PROD) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  if (!isSecureOrigin()) return

  const start = (): void => {
    navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
      if (event.data && event.data.type === 'SW_UPDATED') void maybeShowUpdate()
    })
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((registration) => {
        // Check for a new build whenever the user returns to the tab (the browser also checks on navigation).
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') void registration.update().catch(() => {})
        })
      })
      .catch((err: unknown) => {
        console.warn('Service worker registration failed', err)
      })
  }

  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}

/** Lets a button offer "Install SillyChat". canInstall is false when already installed or the browser cannot prompt. */
export function usePwaInstall(): { canInstall: boolean; promptInstall: () => Promise<InstallOutcome> } {
  const canInstall = useSyncExternalStore(
    (listener) => {
      installListeners.add(listener)
      return () => {
        installListeners.delete(listener)
      }
    },
    () => deferredInstall !== null && !isStandalone(),
    () => false,
  )

  const promptInstall = async (): Promise<InstallOutcome> => {
    const event = deferredInstall
    if (!event) return 'unavailable'
    deferredInstall = null
    notifyInstall()
    await event.prompt()
    const { outcome } = await event.userChoice
    return outcome
  }

  return { canInstall, promptInstall }
}
