import { useSyncExternalStore } from 'react'
import { store } from './store'

/**
 * Per-conversation composer drafts, kept in localStorage under sc_draft_<userId>_<conversationId>, so another
 * account on the same browser never sees them. They are cleared on sign-out (clearDraftsFor).
 * Drafts from before keys carried a user id (sc_draft_<conversationId>) move to the first signed-in account that is
 * a member of that conversation, when it reads that draft.
 */

const PREFIX = 'sc_draft_'
const listeners = new Set<() => void>()

function currentUserId(): number | null {
  return store.getState().me?.id ?? null
}

function userPrefix(userId: number): string {
  return `${PREFIX}${userId}_`
}

/** Moves an unowned legacy draft to this user's key, only when this user can see the conversation. */
function migrateLegacy(userId: number, conversationId: number): void {
  try {
    const legacyKey = PREFIX + conversationId
    const legacy = window.localStorage.getItem(legacyKey)
    if (legacy === null || !store.getState().conversations[conversationId]) return
    const key = userPrefix(userId) + conversationId
    if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, legacy)
    window.localStorage.removeItem(legacyKey)
  } catch {
    // Storage unavailable: nothing to migrate.
  }
}

function read(conversationId: number): string {
  const userId = currentUserId()
  if (userId === null) return ''
  migrateLegacy(userId, conversationId)
  try {
    return window.localStorage.getItem(userPrefix(userId) + conversationId) ?? ''
  } catch {
    return ''
  }
}

export function getDraft(conversationId: number): string {
  return read(conversationId)
}

/** Stores the draft; an empty string removes it. Subscribers are notified only on real changes. */
export function saveDraft(conversationId: number, text: string): void {
  const userId = currentUserId()
  if (userId === null) return
  const key = userPrefix(userId) + conversationId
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

/** Removes every draft this user has on this browser (sign-out, account deletion). */
export function clearDraftsFor(userId: number): void {
  const prefix = userPrefix(userId)
  try {
    const keys: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k?.startsWith(prefix)) keys.push(k)
    }
    keys.forEach((k) => window.localStorage.removeItem(k))
    if (keys.length === 0) return
  } catch {
    return
  }
  listeners.forEach((l) => l())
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
