import { useEffect, useRef } from 'react'
import { actions } from '../../actions'
import { sortConversations } from '../../conv'
import { store } from '../../store'
import type { Conversation } from '../../types'

/** Window event for "edit my last message", fired on ArrowUp in an empty composer. The composer owns the handling. */
export const EDIT_LAST_EVENT = 'sillychat:edit-last'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)
/** Label for the platform's command key, used in hints. */
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl'

export interface ShortcutHandlers {
  /** False while signed out or under maintenance. */
  enabled: boolean
  /** True while a dialog is open; most shortcuts then stand down. */
  modalOpen: boolean
  onSwitcher: () => void
  onHelp: () => void
  onSearch: () => void
}

/** Sidebar order: pinned first, then by recent activity; archived chats are left out. */
function sidebarOrder(list: Conversation[]): Conversation[] {
  const sorted = sortConversations(list).filter((c) => !c.archived)
  return [...sorted.filter((c) => c.pinned), ...sorted.filter((c) => !c.pinned)]
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'
}

/** Opens the next (delta 1) or previous (delta -1) conversation, wrapping; optionally only unread ones. */
function stepConversation(delta: 1 | -1, unreadOnly: boolean): void {
  const s = store.getState()
  const list = sidebarOrder(Object.values(s.conversations))
  const n = list.length
  if (n === 0) return
  const at = list.findIndex((c) => c.id === s.activeId)
  // With nothing open, the first step lands on the first chat (or the last, going backwards).
  const base = at === -1 ? (delta === 1 ? -1 : n) : at
  for (let i = 1; i <= n; i++) {
    const candidate = list[(((base + delta * i) % n) + n) % n]
    if (!unreadOnly || candidate.unreadCount > 0) {
      void actions.openConversation(candidate.id)
      return
    }
  }
}

/** App-wide keyboard shortcuts. Ctrl/Cmd+K always works; the others stand down while a dialog is open. */
export function useGlobalShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = latest.current
      if (!h.enabled || e.defaultPrevented) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()

      if (mod && !e.altKey && !e.shiftKey && key === 'k') {
        e.preventDefault()
        h.onSwitcher()
        return
      }
      if (h.modalOpen) return

      if (mod && e.shiftKey && !e.altKey && key === 'f') {
        e.preventDefault()
        h.onSearch()
        return
      }
      if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        stepConversation(e.key === 'ArrowUp' ? -1 : 1, e.shiftKey)
        return
      }
      if (mod || e.altKey) return

      if (e.key === 'ArrowUp' && !e.shiftKey && e.target instanceof HTMLTextAreaElement && e.target.value === '') {
        window.dispatchEvent(new CustomEvent(EDIT_LAST_EVENT, { detail: { target: e.target } }))
        return
      }
      if (isEditable(e.target)) return

      if (e.key === '?') {
        e.preventDefault()
        h.onHelp()
        return
      }
      if (e.key === '/') {
        const filter = document.querySelector<HTMLInputElement>('.sidebar-filter input')
        if (filter) {
          e.preventDefault()
          filter.focus()
          filter.select()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
