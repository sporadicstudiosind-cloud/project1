import { useEffect, useRef, useState } from 'react'
import { Avatar } from '../components/Avatar'
import { Icon, type IconName } from '../components/Icon'
import { recordNotif, type NotifKind } from '../notifcenter'
import { createStore, useStore } from './store'

export type ToastKind = 'success' | 'error' | 'info' | 'action' | 'message'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastItem {
  id: number
  kind: ToastKind
  message: string
  /** Milliseconds before auto-dismiss. 0 keeps the toast until the user closes it. */
  duration: number
  action?: ToastAction
  /** Optional bold first line. */
  title?: string
  /** Optional avatar (message toasts). */
  avatar?: { name: string; color: string; url: string | null }
  /** Toasts with the same group merge into one (with a counter) instead of stacking. */
  group?: string
  count?: number
  /** Clicking the toast body runs this (e.g. open the chat). */
  onOpen?: () => void
  testid?: string
  /** Bumped when a grouped toast is refreshed, which restarts its timer. */
  rev?: number
  emphasis?: boolean
}

export interface ToastOptions {
  /** Milliseconds before auto-dismiss (0 = until closed). */
  duration?: number
  /** Also save it to the Notification Center. */
  notify?: NotifKind
  title?: string
  testid?: string
}

export interface ToastActionOptions extends ToastOptions {
  label: string
  onClick: () => void
}

export interface MessageToastOptions {
  group: string
  title: string
  message: string
  avatar?: ToastItem['avatar']
  onOpen?: () => void
  duration?: number
  emphasis?: boolean
  testid?: string
}

const MAX_VISIBLE = 4
const DURATION: Record<ToastKind, number> = { success: 3500, info: 4500, action: 6500, error: 8000, message: 6000 }

const toastStore = createStore<ToastItem[]>([])
let nextId = 1

function push(item: Omit<ToastItem, 'id'>): number {
  if (item.group) {
    const existing = toastStore.get().find((t) => t.group === item.group)
    if (existing) {
      toastStore.set((prev) =>
        prev.map((t) => (t.id === existing.id ? { ...t, ...item, id: t.id, count: (t.count ?? 1) + 1, rev: (t.rev ?? 0) + 1 } : t)),
      )
      return existing.id
    }
  }
  const id = nextId++
  toastStore.set((prev) => [...prev, { ...item, id, count: 1 }].slice(-MAX_VISIBLE))
  return id
}

function note(kind: NotifKind | undefined, title: string, body: string) {
  if (kind) recordNotif({ kind, title, body })
}

/**
 * Show a notification from anywhere (no context needed). Each call returns the toast id.
 * Errors use an assertive live region and stay for longer. Use toast.action for undo-style toasts.
 * Pass `notify` to also keep it in the Notification Center.
 */
export const toast = {
  success(message: string, opts?: ToastOptions): number {
    note(opts?.notify, opts?.title ?? 'Done', message)
    return push({ kind: 'success', message, title: opts?.title, testid: opts?.testid, duration: opts?.duration ?? DURATION.success })
  },
  error(message: string, opts?: ToastOptions): number {
    note(opts?.notify, opts?.title ?? 'Problem', message)
    return push({ kind: 'error', message, title: opts?.title, testid: opts?.testid, duration: opts?.duration ?? DURATION.error })
  },
  info(message: string, opts?: ToastOptions): number {
    note(opts?.notify, opts?.title ?? 'Notice', message)
    return push({ kind: 'info', message, title: opts?.title, testid: opts?.testid, duration: opts?.duration ?? DURATION.info })
  },
  action(message: string, opts: ToastActionOptions): number {
    note(opts.notify, opts.title ?? 'Notice', message)
    return push({
      kind: 'action',
      message,
      title: opts.title,
      testid: opts.testid,
      duration: opts.duration ?? DURATION.action,
      action: { label: opts.label, onClick: opts.onClick },
    })
  },
  /** A chat-style toast (avatar, title, preview) that merges per group and opens something on click. */
  message(opts: MessageToastOptions): number {
    return push({
      kind: 'message',
      group: opts.group,
      title: opts.title,
      message: opts.message,
      avatar: opts.avatar,
      onOpen: opts.onOpen,
      emphasis: opts.emphasis,
      testid: opts.testid,
      duration: opts.duration ?? DURATION.message,
    })
  },
  /** Replace a toast's text in place (e.g. "Reconnecting…" → "Connected"). */
  update(id: number, patch: Partial<Omit<ToastItem, 'id'>>): void {
    toastStore.set((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch, rev: (t.rev ?? 0) + 1 } : t)))
  },
  /** Remove one toast by id, or every toast when called without an id. */
  dismiss(id?: number): void {
    toastStore.set((prev) => (id === undefined ? [] : prev.filter((t) => t.id !== id)))
  },
  dismissGroup(group: string): void {
    toastStore.set((prev) => prev.filter((t) => t.group !== group))
  },
}

const ICON: Partial<Record<ToastKind, IconName>> = {
  success: 'check',
  error: 'alert',
  info: 'info',
}

function ToastView({ item }: { item: ToastItem }) {
  const [paused, setPaused] = useState(false)
  // Time left on the timer. Kept across pause/resume so hovering does not restart the countdown.
  const remaining = useRef(item.duration)
  const startedAt = useRef(0)
  const lastRev = useRef(item.rev)
  if (lastRev.current !== item.rev) {
    lastRev.current = item.rev
    remaining.current = item.duration // refreshed (new message in the same chat): start over
  }

  useEffect(() => {
    if (paused || item.duration <= 0) return
    startedAt.current = Date.now()
    const timer = window.setTimeout(() => toast.dismiss(item.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current))
    }
  }, [paused, item.id, item.duration, item.rev])

  const icon = ICON[item.kind]
  const open = item.onOpen
  const body = (
    <>
      {item.avatar ? (
        <Avatar name={item.avatar.name} color={item.avatar.color} url={item.avatar.url} size={34} />
      ) : (
        icon && <Icon name={icon} size={16} />
      )}
      <span className="ui-toast-text">
        {item.title && (
          <span className="ui-toast-title">
            {item.title}
            {(item.count ?? 1) > 1 && <span className="ui-toast-count">{item.count}</span>}
          </span>
        )}
        <span className="ui-toast-msg">{item.message}</span>
      </span>
    </>
  )
  return (
    <div
      className={`ui-toast ui-toast-${item.kind}${item.emphasis ? ' is-emphasis' : ''}`}
      data-testid={item.testid ?? 'toast'}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false)
      }}
    >
      {open ? (
        <button type="button" className="ui-toast-body" onClick={() => { open(); toast.dismiss(item.id) }}>
          {body}
        </button>
      ) : (
        <span className="ui-toast-body">{body}</span>
      )}
      {item.action && (
        <button
          type="button"
          className="ui-toast-action"
          onClick={() => {
            item.action?.onClick()
            toast.dismiss(item.id)
          }}
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        className="ui-toast-close"
        aria-label="Dismiss notification"
        onClick={() => toast.dismiss(item.id)}
      >
        <Icon name="x" size={14} />
      </button>
      {item.duration > 0 && <span className="ui-toast-timer" key={item.rev ?? 0} style={{ animationDuration: `${item.duration}ms`, animationPlayState: paused ? 'paused' : 'running' }} />}
    </div>
  )
}

/** Renders the toast stack (top of the screen). Mount once near the app root (or use UiHosts). */
export function ToastHost() {
  const items = useStore(toastStore)
  const polite = items.filter((t) => t.kind !== 'error')
  const assertive = items.filter((t) => t.kind === 'error')
  // Both live regions always exist, so screen readers announce content added later.
  return (
    <div className="ui-toasts">
      <div className="ui-toast-region" role="status" aria-live="polite">
        {polite.map((item) => (
          <ToastView key={item.id} item={item} />
        ))}
      </div>
      <div className="ui-toast-region" role="alert" aria-live="assertive">
        {assertive.map((item) => (
          <ToastView key={item.id} item={item} />
        ))}
      </div>
    </div>
  )
}
