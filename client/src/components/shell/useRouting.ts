import { useEffect, useRef, useState } from 'react'
import { actions } from '../../actions'
import { useAppState } from '../../hooks'
import { store } from '../../store'
import { isPhone, writePhoneRoute } from '../../backstack'
import { readLastConversation, writeLastConversation } from '../../lastConversation'

/** Window event SCROLL listens for: {conversationId, messageId} to scroll to and flash a message. */
export const JUMP_EVENT = 'sillychat:jump'

const HASH_RE = /^#c\/(\d+)(?:\/m\/(\d+))?$/

export interface RouteHash {
  conversationId: number | null
  messageId: number | null
}

/** Parses `#c/<conversationId>` and `#c/<conversationId>/m/<messageId>`. Anything else is no route. */
export function parseRouteHash(hash: string): RouteHash {
  const m = HASH_RE.exec(hash)
  if (!m) return { conversationId: null, messageId: null }
  return { conversationId: Number(m[1]), messageId: m[2] ? Number(m[2]) : null }
}

interface JumpRequest {
  conversationId: number
  messageId: number
  nonce: number
}

/** The current URL with its hash replaced by `hash` (empty string clears it). */
function urlWithHash(hash: string): string {
  return `${window.location.pathname}${window.location.search}${hash}`
}

/** Opens a conversation by id, fetching it first when it is not in the store. False when we cannot see it. */
async function openById(id: number): Promise<boolean> {
  if (!store.getState().conversations[id]) await actions.fetchConversation(id)
  if (!store.getState().conversations[id]) return false
  await actions.openConversation(id)
  return true
}

/**
 * Keeps the open conversation in step with the URL and with the last conversation this browser had open:
 * - on sign-in, opens the conversation in the hash (#c/<id>, optionally /m/<messageId>), else the remembered one;
 * - when the active conversation changes, updates the hash (push for user navigation, replace for restores);
 * - on hashchange (Back and Forward included), opens the conversation the hash names;
 * - once a deep link's conversation is active, dispatches `sillychat:jump` for SCROLL.
 */
export function useRouting(meId: number | null): void {
  const { activeId } = useAppState()
  const [ready, setReady] = useState(false)
  const [jump, setJump] = useState<JumpRequest | null>(null)
  const restoredFor = useRef<number | null>(null)
  // The first hash write after a restore replaces the entry instead of adding one.
  const replaceNext = useRef(false)

  // 1. Restore on sign-in.
  useEffect(() => {
    if (meId === null) {
      restoredFor.current = null
      setReady(false)
      return
    }
    if (restoredFor.current === meId) return
    restoredFor.current = meId
    const route = parseRouteHash(window.location.hash)
    // An explicit link wins: #c/<id> here, or a message link (#message-<id>, #/c/<id>/message-<id>) that
    // actions.bootstrap jumps to. Only a bare URL falls back to the last conversation this account had open.
    const messageLink = /^#(?:\/c\/\d+\/)?message-\d+$/.test(window.location.hash)
    // Phones start on the chat list instead: it is the first screen there, not something behind the chat.
    const target = route.conversationId ?? (messageLink || isPhone() ? null : readLastConversation(meId))
    void (async () => {
      try {
        if (target !== null) {
          // openById fetches the conversation when the list has not loaded yet; if this account is no longer a
          // member it is not opened and the remembered id is dropped below (activeId stays null).
          const opened = await openById(target)
          if (opened && route.conversationId !== null && route.messageId !== null) {
            setJump({ conversationId: route.conversationId, messageId: route.messageId, nonce: Date.now() })
          }
        }
      } catch {
        // Stays on the welcome panel.
      }
      replaceNext.current = true
      setReady(true)
    })()
  }, [meId])

  // 2. Active conversation -> URL and last-open memory.
  useEffect(() => {
    if (!ready || meId === null) return
    writeLastConversation(meId, activeId)
    const shown = () => parseRouteHash(window.location.hash).conversationId
    if (isPhone()) {
      replaceNext.current = false
      writePhoneRoute(() => store.getState().activeId, shown, (id) => urlWithHash(id === null ? '' : `#c/${id}`))
      return
    }
    const current = shown()
    if (current === activeId) {
      replaceNext.current = false
      return
    }
    const url = urlWithHash(activeId === null ? '' : `#c/${activeId}`)
    if (replaceNext.current) window.history.replaceState(window.history.state, '', url)
    else window.history.pushState(null, '', url)
    replaceNext.current = false
  }, [ready, meId, activeId])

  // 3. Hash changes (Back, Forward, typed or pasted links) -> open that conversation.
  useEffect(() => {
    if (!ready || meId === null) return
    const onHashChange = () => {
      const route = parseRouteHash(window.location.hash)
      const current = store.getState().activeId
      if (route.conversationId === null) {
        if (current !== null) void actions.openConversation(null)
        return
      }
      if (route.conversationId === current) {
        if (route.messageId !== null) {
          setJump({ conversationId: route.conversationId, messageId: route.messageId, nonce: Date.now() })
        }
        return
      }
      void openById(route.conversationId).then((opened) => {
        if (!opened) {
          // Not a conversation we can see: put the hash back to what is open.
          const now = store.getState().activeId
          window.history.replaceState(window.history.state, '', urlWithHash(now === null ? '' : `#c/${now}`))
          return
        }
        if (route.messageId !== null) {
          setJump({ conversationId: route.conversationId as number, messageId: route.messageId, nonce: Date.now() })
        }
      })
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [ready, meId])

  // 4. Deliver a pending jump once its conversation is the active one (children have mounted by then).
  useEffect(() => {
    if (!jump) return
    if (activeId !== jump.conversationId) {
      setJump(null)
      return
    }
    window.dispatchEvent(
      new CustomEvent(JUMP_EVENT, { detail: { conversationId: jump.conversationId, messageId: jump.messageId } }),
    )
    setJump(null)
  }, [jump, activeId])
}
