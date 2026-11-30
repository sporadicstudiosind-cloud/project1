// The conversation each account last had open in this browser, so a reload (or a Chromebook discarding the tab)
// lands back in it. Keyed by user id so another account on the same browser never restores someone else's chat.
// Every access is guarded: storage can be blocked (private windows, site data off) and the app works without it.

const PREFIX = 'sillychat-last-conv:'
// Earlier name of the same per-user key; read once and replaced.
const LEGACY_PREFIX = 'sillychat-last-open:'

export function readLastConversation(userId: number): number | null {
  try {
    const raw = localStorage.getItem(PREFIX + userId) ?? localStorage.getItem(LEGACY_PREFIX + userId)
    const id = Number(raw)
    return Number.isInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

export function writeLastConversation(userId: number, id: number | null): void {
  try {
    localStorage.removeItem(LEGACY_PREFIX + userId)
    if (id === null) localStorage.removeItem(PREFIX + userId)
    else localStorage.setItem(PREFIX + userId, String(id))
  } catch {
    // Not remembered; the app still works.
  }
}

export function clearLastConversation(userId: number): void {
  writeLastConversation(userId, null)
}
