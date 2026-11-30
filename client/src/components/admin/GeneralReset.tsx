import { useEffect, useState } from 'react'
import { errorMessage, req } from '../../api'
import { toast } from '../../ui'
import type { AdminUser, Me } from '../../types'
import { can, canActOn } from './access'
import '../../general.css'

interface GeneralState { hidden: boolean; notify: 'all' | 'mentions' | 'none' }

const stateLabel = (g: GeneralState) => {
  const parts = [g.hidden ? 'Hidden' : 'Visible']
  if (g.notify === 'none') parts.push('Muted')
  else if (g.notify === 'all') parts.push('All notifications')
  else parts.push('Mentions only')
  return parts.join(' · ')
}

/** Admin drawer row: shows the user's #general state (hidden / notify level) with a one-click restore. */
export function GeneralReset({ me, user }: { me: Me; user: AdminUser }) {
  const [general, setGeneral] = useState<GeneralState | null>(null)
  const [busy, setBusy] = useState(false)
  const hasPerm = can(me, 'edit_users')
  const permitted = hasPerm && (me.id === user.id ? me.role === 'owner' : canActOn(me, user))

  useEffect(() => {
    let live = true
    req<{ general?: GeneralState }>('GET', `/admin/users/${user.id}`)
      .then((r) => { if (live && r.general) setGeneral(r.general) })
      .catch(() => undefined)
    return () => { live = false }
  }, [user.id])

  if (!general) return null
  const isDefault = !general.hidden && general.notify === 'mentions'

  const reset = async () => {
    setBusy(true)
    try {
      const r = await req<{ general: GeneralState }>('POST', `/admin/users/${user.id}/general/reset`)
      setGeneral(r.general)
      toast.success(`#general restored for @${user.username}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="drawer-section admin-general" aria-label="#general" data-testid="admin-general">
      <div>
        <h4>#general</h4>
        <span className="ag-state" data-testid="admin-general-state">{stateLabel(general)}</span>
      </div>
      {/* Not rendered at all without edit_users (staff only see what they may use). */}
      {hasPerm && (
        <button type="button" className="btn" data-testid="admin-general-reset" disabled={busy || isDefault || !permitted} onClick={() => void reset()}>
          Restore #general
        </button>
      )}
    </section>
  )
}
