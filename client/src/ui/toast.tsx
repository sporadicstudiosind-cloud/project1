import { useEffect, useRef, useState } from 'react'
import { Icon, type IconName } from '../components/Icon'
import { createStore, useStore } from './store'

export type ToastKind = 'success' | 'error' | 'info' | 'action'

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
}

export interface ToastOptions {
  /** Milliseconds before auto-dismiss (0 = until closed). */
  duration?: number
}

export interface ToastActionOptions extends ToastOptions {
  label: string
  onClick: () => void
}

const MAX_VISIBLE = 4
const DURATION: Record<ToastKind, number> = { success: 4000, info: 4000, action: 6000, error: 8000 }

const toastStore = createStore<ToastItem[]>([])
let nextId = 1

function push(item: Omit<ToastItem, 'id'>): number {
  const id = nextId++
  toastStore.set((prev) => [...prev, { ...item, id }].slice(-MAX_VISIBLE))
  return id
}

/**
 * Show a notification from anywhere (no context needed). Each call returns the toast id.
 * Errors use an assertive live region and stay for longer. Use toast.action for undo-style toasts.
 */
export const toast = {
  success(message: string, opts?: ToastOptions): number {
    return push({ kind: 'success', message, duration: opts?.duration ?? DURATION.success })
  },
  error(message: string, opts?: ToastOptions): number {
    return push({ kind: 'error', message, duration: opts?.duration ?? DURATION.error })
  },
  info(message: string, opts?: ToastOptions): number {
    return push({ kind: 'info', message, duration: opts?.duration ?? DURATION.info })
  },
  action(message: string, opts: ToastActionOptions): number {
    return push({
      kind: 'action',
      message,
      duration: opts.duration ?? DURATION.action,
      action: { label: opts.label, onClick: opts.onClick },
    })
  },
  /** Remove one toast by id, or every toast when called without an id. */
  dismiss(id?: number): void {
    toastStore.set((prev) => (id === undefined ? [] : prev.filter((t) => t.id !== id)))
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

  useEffect(() => {
    if (paused || item.duration <= 0) return
    startedAt.current = Date.now()
    const timer = window.setTimeout(() => toast.dismiss(item.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current))
    }
  }, [paused, item.id, item.duration])

  const icon = ICON[item.kind]
  return (
    <div
      className={`ui-toast ui-toast-${item.kind}`}
      data-testid="toast"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false)
      }}
    >
      {icon && <Icon name={icon} size={16} />}
      <span className="ui-toast-msg">{item.message}</span>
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
    </div>
  )
}

/** Renders the toast stack. Mount once near the app root (or use UiHosts). */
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
