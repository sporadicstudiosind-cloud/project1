import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useToast, type ToastOptions } from '../../ds'
import { api, errorMessage } from '../../api'
import { store } from '../../store'
import type { Message } from '../../types'

/** ds toast when a ToastProvider is mounted, otherwise a no-op, so the chat never crashes on a missing provider. */
export function useSafeToast(): (message: ReactNode, opts?: ToastOptions) => void {
  let fn: ((message: ReactNode, opts?: ToastOptions) => void) | null = null
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    fn = useToast()
  } catch {
    fn = null
  }
  const ref = useRef(fn)
  ref.current = fn
  return useCallback((m: ReactNode, o?: ToastOptions) => ref.current?.(m, o), [])
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function messageLink(messageId: number): string {
  return `${window.location.href.split('#')[0]}#message-${messageId}`
}

/** Composer listens for this and inserts the quoted text (same event 1.4 uses). */
export function dispatchQuote(conversationId: number, body: string): void {
  const text = body.split('\n').map((l) => `> ${l}`).join('\n')
  window.dispatchEvent(new CustomEvent('sillychat:quote', { detail: { conversationId, text } }))
}

export async function setStar(msg: Message, on: boolean): Promise<void> {
  await api.star(msg.id, on)
  const latest = store.getState().messages[msg.conversationId]?.items.find((m) => m.id === msg.id) ?? msg
  store.dispatch({ type: 'messageUpdated', message: { ...latest, starred: on } })
}

export async function setBookmark(msg: Message, on: boolean): Promise<void> {
  await api.bookmark(msg.id, on)
  const latest = store.getState().messages[msg.conversationId]?.items.find((m) => m.id === msg.id) ?? msg
  store.dispatch({ type: 'messageUpdated', message: { ...latest, bookmarked: on } })
}

export { errorMessage }

/** Strips test ids and ids inside the goo "background" layer so ds BubbleGroup's doubled content is not found twice. */
export function useGhostDetect(active: boolean, onGhost: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (active && ref.current?.closest('.ds-bubble-layer--bg')) onGhost()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return ref
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function fullTime(ts: number): string {
  return new Date(ts).toLocaleString([], { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
