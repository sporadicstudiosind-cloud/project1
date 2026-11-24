import { useSyncExternalStore } from 'react'

/**
 * Set when an API call answers 503 {maintenance: true}. Kept free of other imports so api.ts can use it without
 * a dependency cycle.
 */
export interface ApiMaintenance {
  message: string
}

const DEFAULT_MESSAGE = 'We are doing maintenance. Please try again in a few minutes.'

let current: ApiMaintenance | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): ApiMaintenance | null {
  return current
}

/** Called from the fetch wrapper when the server answers 503 with maintenance: true. */
export function reportMaintenance(message: string): void {
  const text = message.trim() || DEFAULT_MESSAGE
  if (current && current.message === text) return
  current = { message: text }
  listeners.forEach((l) => l())
}

export function clearMaintenance(): void {
  if (current === null) return
  current = null
  listeners.forEach((l) => l())
}

export function useApiMaintenance(): ApiMaintenance | null {
  return useSyncExternalStore(subscribe, getSnapshot)
}
