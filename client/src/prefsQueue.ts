// ---- prefs ---- Debounced upload of appearance changes to the account (PATCH /api/users/me {prefs}).
// Leaf module (no imports of theme.ts etc.) so the setters there can call queuePrefsSync without a cycle.
import { api } from './api'
import type { AccountPrefs } from './types'

const DEBOUNCE_MS = 600

let enabled = false
let applying = false
let pending: AccountPrefs = {}
let timer: number | undefined

/** Turned on while a user is signed in; off after sign-out so a device's local tweaks never reach another account. */
export function setPrefsSyncEnabled(on: boolean): void {
  enabled = on
  if (!on) {
    pending = {}
    window.clearTimeout(timer)
  }
}

/** Runs fn with uploads suppressed (used while applying account prefs to the device). */
export function withoutPrefsSync(fn: () => void): void {
  applying = true
  try {
    fn()
  } finally {
    applying = false
  }
}

export function flushPrefsSync(): Promise<void> {
  window.clearTimeout(timer)
  const patch = pending
  pending = {}
  if (!enabled || !Object.keys(patch).length) return Promise.resolve()
  return api.updateMe({ prefs: patch }).then(() => undefined, () => {
    // Offline or refused: localStorage keeps the value; the next change or sign-in reconciles.
  })
}

export function queuePrefsSync(patch: AccountPrefs): void {
  if (!enabled || applying) return
  pending = { ...pending, ...patch }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void flushPrefsSync(), DEBOUNCE_MS)
}
