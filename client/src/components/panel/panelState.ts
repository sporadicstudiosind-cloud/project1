import { useSyncExternalStore } from 'react'

/** Open/close and tab state of the side panel. Module-level so the toggle and the panel share it. */

export type PanelTab = 'info' | 'media' | 'starred' | 'thread'

export interface ThreadRef {
  conversationId: number
  messageId: number
}

export interface PanelState {
  open: boolean
  tab: PanelTab
  thread: ThreadRef | null
}

let state: PanelState = { open: false, tab: 'info', thread: null }
const listeners = new Set<() => void>()

function setState(next: Partial<PanelState>): void {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPanelState(): PanelState {
  return state
}

export function usePanelState(): PanelState {
  return useSyncExternalStore(subscribe, getPanelState)
}

export function openPanel(tab?: PanelTab): void {
  setState({ open: true, ...(tab ? { tab } : {}) })
}

export function togglePanel(): void {
  setState({ open: !state.open })
}

export function closePanel(): void {
  setState({ open: false })
}

export function setPanelTab(tab: PanelTab): void {
  setState({ tab })
}

export function openThread(ref: ThreadRef): void {
  setState({ open: true, tab: 'thread', thread: ref })
}

export function closeThread(): void {
  setState({ thread: null, tab: state.tab === 'thread' ? 'info' : state.tab })
}
