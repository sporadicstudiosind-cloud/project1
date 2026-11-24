import { useState, useSyncExternalStore } from 'react'
import { socket } from '../../socket'
import { usePresence } from '../../motion/usePresence'
import './scroll.css'

type Status = 'idle' | 'connected' | 'reconnecting' | 'offline'

const CONNECTED_MS = 2000
const TEXT: Record<Exclude<Status, 'idle'>, string> = {
  connected: 'Connected',
  reconnecting: 'Reconnecting…',
  offline: "You're offline",
}

// Module-level so the status survives remounts (ChatView remounts per conversation) and every listener is
// attached once. 'idle' = never disconnected, so the banner stays hidden.
let status: Status = 'idle'
let hideTimer: number | undefined
const listeners = new Set<() => void>()

function setStatus(next: Status): void {
  if (next === status) return
  status = next
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getStatus(): Status {
  return status
}

function onDown(): void {
  setStatus(navigator.onLine ? 'reconnecting' : 'offline')
}

function onConnect(): void {
  if (status === 'idle') return
  setStatus('connected')
  window.clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => {
    // Only hide the "Connected" note; a drop during those two seconds has its own status.
    if (status === 'connected') setStatus('idle')
  }, CONNECTED_MS)
}

let started = false
function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  if (!navigator.onLine) status = 'offline'
  socket.on('connect', onConnect)
  socket.on('disconnect', onDown)
  socket.on('connect_error', onDown)
  window.addEventListener('offline', () => setStatus('offline'))
  window.addEventListener('online', () => {
    // The socket reconnects on its own; "Connected" follows the connect event.
    if (status === 'offline') setStatus('reconnecting')
  })
}
start()

/** Slim status bar for the socket connection: "Reconnecting…", "You're offline", and a brief "Connected". */
export function ConnectionBanner() {
  const current = useSyncExternalStore(subscribe, getStatus)
  // The last visible status, so the banner can fade out with its text still in place.
  const [shown, setShown] = useState<Exclude<Status, 'idle'>>(current === 'idle' ? 'connected' : current)
  if (current !== 'idle' && current !== shown) setShown(current)
  const { present, closing } = usePresence(current !== 'idle', 200)
  if (!present) return null
  return (
    <div
      className="connection-banner"
      role="status"
      data-state={shown}
      data-closing={closing ? '' : undefined}
      inert={closing}
      data-testid="connection-banner"
    >
      {TEXT[shown]}
    </div>
  )
}
