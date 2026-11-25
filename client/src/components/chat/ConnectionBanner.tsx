import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from '../../ui'
import { socket } from '../../socket'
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

/** Connection status as a toast at the top: "Reconnecting…" / "You're offline" stay until fixed, then "Connected" briefly. */
export function ConnectionBanner() {
  const current = useSyncExternalStore(subscribe, getStatus)
  const id = useRef<number | null>(null)
  useEffect(() => {
    if (current === 'idle') {
      if (id.current != null) toast.dismiss(id.current)
      id.current = null
      return
    }
    const kind = current === 'connected' ? 'success' : 'info'
    if (id.current == null) {
      id.current = current === 'connected' ? null : toast.info(TEXT[current], { duration: 0, title: 'Connection', testid: 'connection-banner' })
    } else {
      toast.update(id.current, { message: TEXT[current], kind, duration: current === 'connected' ? CONNECTED_MS : 0 })
      if (current === 'connected') id.current = null
    }
  }, [current])
  return null
}
