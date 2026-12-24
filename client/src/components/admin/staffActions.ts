// ---- v4:CLIENT-ADMIN ----
import { socket } from '../../socket'
import { store } from '../../store'
import type { AuditEntry } from '../../types'
import { toast } from '../../ui'

/** Payload of the `staff:action` socket event (sent to the owner's sockets for destructive actions by others). */
export interface StaffActionPayload {
  admin: { id: number; displayName: string }
  action: string
  target: { type: string; id: number | null; label: string | null }
  at: number
}

/** "Alice banned @bob" style sentence, reusing the audit wording so the toast and the audit log agree. */
export async function staffActionSentence(p: StaffActionPayload): Promise<string> {
  const { auditSentence } = await import('./ux2/auditFormat') // only the owner ever needs it
  const entry = {
    id: 0,
    admin: p.admin,
    action: p.action,
    targetType: p.target.type,
    targetId: p.target.id,
    target: p.target,
    details: null,
    createdAt: p.at,
  } as AuditEntry
  return auditSentence(entry)
}

/** Owner-only toast for staff actions. Returns the unbind function. */
export function bindStaffActions(): () => void {
  const onAction = (p: StaffActionPayload) => {
    const me = store.getState().me
    if (!me || me.role !== 'owner' || !p?.admin) return
    if (p.admin.id === me.id) return
    void staffActionSentence(p).then((text) => toast.info(text, { duration: 7000, title: 'Staff action', notify: 'staff' }), () => undefined)
  }
  socket.on('staff:action', onAction)
  return () => socket.off('staff:action', onAction)
}
// ---- end v4:CLIENT-ADMIN ----
