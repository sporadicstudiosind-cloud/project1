import { useSyncExternalStore } from 'react'
import { queuePrefsSync } from './prefsQueue' // ---- prefs ----

// Chat backgrounds are CSS patterns tinted from the current theme: no images, so they cost no storage.
export const CHAT_BGS = [
  { id: 'none', name: 'Plain' },
  { id: 'dots', name: 'Dots' },
  { id: 'grid', name: 'Grid paper' },
  { id: 'waves', name: 'Waves' },
  { id: 'confetti', name: 'Confetti' },
  { id: 'glow', name: 'Glow' },
  { id: 'stripes', name: 'Stripes' },
] as const
export type ChatBg = (typeof CHAT_BGS)[number]['id']

const KEY = 'sillychat-chat-bg'
const listeners = new Set<() => void>()
function read(): ChatBg {
  try {
    const v = localStorage.getItem(KEY)
    if (v && CHAT_BGS.some((b) => b.id === v)) return v as ChatBg
  } catch { /* storage blocked */ }
  return 'none'
}
function apply(id: ChatBg) {
  if (id === 'none') delete document.documentElement.dataset.chatBg
  else document.documentElement.dataset.chatBg = id
}
export const getChatBg = read // ---- prefs ----
export function initChatBg() { apply(read()) }
export function setChatBg(id: ChatBg) {
  try { localStorage.setItem(KEY, id) } catch { /* storage blocked */ }
  apply(id)
  listeners.forEach((l) => l())
  queuePrefsSync({ chatBg: id }) // ---- prefs ----
}
export function useChatBg(): ChatBg {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, read)
}
