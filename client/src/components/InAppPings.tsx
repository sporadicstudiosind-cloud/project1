import { useEffect, useSyncExternalStore } from 'react'
import { Avatar } from './Avatar'
import '../pings.css'

export interface Ping {
  conversationId: number
  messageId: number
  title: string
  /** Group chats: who sent it. */
  sender: string | null
  preview: string
  mention: boolean
  color: string
  avatarUrl: string | null
  avatarName: string
  onOpen: () => void
}
type Live = Ping & { key: number; count: number; leaving?: boolean }

const MAX = 3
const TTL = 6000
let pings: Live[] = []
let seq = 0
const listeners = new Set<() => void>()
const timers = new Map<number, number>()
const emit = () => listeners.forEach((l) => l())

function schedule(key: number) {
  window.clearTimeout(timers.get(key))
  timers.set(key, window.setTimeout(() => dismiss(key), TTL))
}

/** Shows (or refreshes, one per chat) an in-app message ping. */
export function pushPing(p: Ping) {
  const existing = pings.find((x) => x.conversationId === p.conversationId && !x.leaving)
  if (existing) {
    pings = pings.map((x) => (x === existing ? { ...x, ...p, key: x.key, count: x.count + 1 } : x))
    schedule(existing.key)
  } else {
    const key = ++seq
    pings = [{ ...p, key, count: 1 }, ...pings].slice(0, MAX)
    schedule(key)
  }
  emit()
}

export function dismiss(key: number) {
  window.clearTimeout(timers.get(key))
  timers.delete(key)
  pings = pings.map((x) => (x.key === key ? { ...x, leaving: true } : x))
  emit()
  window.setTimeout(() => {
    pings = pings.filter((x) => x.key !== key)
    emit()
  }, 200)
}

/** Clears pings for a chat the user just opened. */
export function clearPingsFor(conversationId: number) {
  for (const p of pings) if (p.conversationId === conversationId && !p.leaving) dismiss(p.key)
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Mount once. Stack of clickable pings in the top-right corner. */
export function InAppPings({ activeId }: { activeId: number | null }) {
  const list = useSyncExternalStore(subscribe, () => pings)
  useEffect(() => {
    if (activeId != null) clearPingsFor(activeId)
  }, [activeId])

  if (!list.length) return null
  return (
    <div className="pings" role="region" aria-label="New messages" aria-live="polite">
      {list.map((p) => (
        <div
          key={p.key}
          className={`ping${p.mention ? ' ping--mention' : ''}`}
          data-leaving={p.leaving || undefined}
          data-testid="in-app-ping"
          onMouseEnter={() => window.clearTimeout(timers.get(p.key))}
          onMouseLeave={() => !p.leaving && schedule(p.key)}
        >
          <button
            className="ping-main"
            onClick={() => {
              p.onOpen()
              dismiss(p.key)
            }}
          >
            <Avatar name={p.avatarName} color={p.color} url={p.avatarUrl} size={36} />
            <span className="ping-text">
              <span className="ping-title">
                {p.title}
                {p.count > 1 && <span className="ping-count">{p.count}</span>}
                {p.mention && <span className="ping-tag">@ you</span>}
              </span>
              <span className="ping-preview">
                {p.sender && <strong>{p.sender}: </strong>}
                {p.preview}
              </span>
            </span>
          </button>
          <button className="ping-close" aria-label="Dismiss" onClick={() => dismiss(p.key)}>
            ×
          </button>
          <span className="ping-timer" key={`${p.key}-${p.count}`} />
        </div>
      ))}
    </div>
  )
}
