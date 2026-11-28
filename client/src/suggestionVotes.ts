// ---- algo ---- Suggestion box votes on the client: an overlay of live counts over the votes carried by message payloads.
// The server sends `message:votes` {conversationId, messageId, up, down} to the box on every change (counts only); the
// viewer's own vote (`mine`) comes from message payloads and from their own vote responses.
import { useSyncExternalStore } from 'react'
import { req } from './api'
import { socket } from './socket'
import type { Message, SuggestionVotes } from './types'

const overlay = new Map<number, SuggestionVotes>()
const listeners = new Set<() => void>()
let version = 0
const bump = () => {
  version++
  for (const l of listeners) l()
}

let bound = false
function bind() {
  if (bound) return
  bound = true
  socket.on('message:votes', (p: { messageId: number; up: number; down: number }) => {
    if (!p || typeof p.messageId !== 'number') return
    const prev = overlay.get(p.messageId)
    overlay.set(p.messageId, { up: p.up, down: p.down, mine: prev?.mine ?? 0, mineKnown: prev?.mineKnown ?? false })
    bump()
  })
}

function subscribe(fn: () => void) {
  bind()
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Live votes for a message: the overlay when it knows more than the payload, else the payload (or zeros). */
export function useVotes(msg: Message): SuggestionVotes {
  useSyncExternalStore(subscribe, () => version)
  const base = msg.votes ?? { up: 0, down: 0, mine: 0 }
  const live = overlay.get(msg.id)
  if (!live) return base
  return { up: live.up, down: live.down, mine: live.mineKnown ? live.mine : base.mine }
}

/** Toggles the viewer's vote (the same value again clears it). Throws ApiError on refusal. */
export async function castVote(msg: Message, value: 1 | -1): Promise<SuggestionVotes> {
  const r = await req<{ votes: SuggestionVotes }>('POST', `/conversations/${msg.conversationId}/messages/${msg.id}/vote`, { value })
  overlay.set(msg.id, { ...r.votes, mineKnown: true })
  bump()
  return r.votes
}

/** "Top" page of the Suggestion box, ranked by the server (Wilson score lower bound). */
export function fetchTopSuggestions(conversationId: number, page: number) {
  return req<{ messages: (Message & { score?: number })[]; page: number; hasMore: boolean }>('GET', `/conversations/${conversationId}/top?page=${page}`)
}

/** Messages that get vote buttons: top-level user messages in the Suggestion box. */
export const isVotable = (msg: Message, globalKind: string | null | undefined) =>
  globalKind === 'suggestions' && (msg.kind ?? 'user') === 'user' && !msg.deleted && !msg.replyTo && !msg.pending && !msg.failed
