import { useSyncExternalStore } from 'react'

/**
 * Set when the server answers 403 {deviceBlocked: true}: the owner blocked this device outright (device ban). Kept free
 * of other imports so api.ts can use it without a dependency cycle. Stays set until the page is reloaded.
 */
let blocked: string | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function reportDeviceBlocked(message: string): void {
  const text = message.trim() || 'This device has been blocked from SillyChat.'
  if (blocked === text) return
  blocked = text
  listeners.forEach((l) => l())
}

export function useDeviceBlocked(): string | null {
  return useSyncExternalStore(subscribe, () => blocked)
}
