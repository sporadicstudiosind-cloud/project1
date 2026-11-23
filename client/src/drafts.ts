import { useSyncExternalStore } from 'react'

/** Per-conversation composer drafts, kept in localStorage under sc_draft_<id>. */

const PREFIX = 'sc_draft_'
const listeners = new Set<() => void>()

function read(conversationId: number): string {
  try {
    return window.localStorage.getItem(PREFIX + conversationId) ?? ''
  } catch {
    return ''
  }
}

export function getDraft(conversationId: number): string {
  return read(conversationId)
}

/** Stores the draft; an empty string removes it. Subscribers are notified only on real changes. */
export function saveDraft(conversationId: number, text: string): void {
  const key = PREFIX + conversationId
  try {
    const prev = window.localStorage.getItem(key)
    if (text === '') {
      if (prev === null) return
      window.localStorage.removeItem(key)
    } else {
      if (prev === text) return
      window.localStorage.setItem(key, text)
    }
  } catch {
    // Storage unavailable (private mode, quota): drafts simply aren't kept.
    return
  }
  listeners.forEach((l) => l())
}

export function clearDraft(conversationId: number): void {
  saveDraft(conversationId, '')
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Live draft text for a conversation ('' when none). */
export function useDraft(conversationId: number): string {
  return useSyncExternalStore(subscribe, () => read(conversationId))
}
