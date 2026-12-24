// Live events for the owner's powers: a staff request arrives, an answer comes back, a chat is locked, everyone gets a treat.
import { actions } from './actions'
import { socket } from './socket'
import { setStaffWaiting } from './staffWaiting'
import { store } from './store'
import { toast } from './ui'

const listeners = new Set<() => void>()
/** The open "Your powers" page refreshes when a new request arrives. */
export const onStaffRequest = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

export function bindPowers(): () => void {
  const onRequest = (p: { by: { displayName: string }; label: string }) => {
    setStaffWaiting((n) => n + 1)
    listeners.forEach((f) => f())
    toast.info(`${p.by.displayName} wants to ${p.label}`, { title: 'Needs your OK', duration: 9000, notify: 'staff' })
  }
  const onAnswer = (p: { label: string; ok: boolean; error: string | null }) => {
    if (!p.ok) toast.info(`The owner said no to: ${p.label}`)
    else if (p.error) toast.error(`The owner said yes, but it did not go through: ${p.error}`)
    else toast.success(`The owner said yes: ${p.label}`)
  }
  const onReadOnly = (p: { id: number; on: boolean }) => {
    const conv = store.getState().conversations[p.id]
    if (conv) actions.upsertConversation({ ...conv, readOnly: p.on })
  }
  const onParty = (p: { kind: string; amount?: number }) => { void import('./next/shell/Party').then((m) => m.party(p)) }
  socket.on('staff:request', onRequest)
  socket.on('staff:answer', onAnswer)
  socket.on('chat:read-only', onReadOnly)
  socket.on('site:party', onParty)
  return () => { socket.off('staff:request', onRequest); socket.off('staff:answer', onAnswer); socket.off('chat:read-only', onReadOnly); socket.off('site:party', onParty) }
}
