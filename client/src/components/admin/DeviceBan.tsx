import { useEffect, useState } from 'react'
import { errorMessage, req } from '../../api'
import { toast } from '../../ui'
import type { AdminUser, Me } from '../../types'
import { can } from './access'
import '../../general.css'

/** Device links of a user (hashed sc_dev ids). While the user is banned/suspended, non-exempt devices cannot sign up. */
interface DeviceState { devices: number; exempt: number; blocking: boolean }
type DeviceAction = 'exempt' | 'unexempt' | 'clear'

const label = (d: DeviceState) => {
  if (d.devices === 0) return 'No devices linked'
  const parts = [`${d.devices} device${d.devices === 1 ? '' : 's'} linked`]
  if (d.exempt) parts.push(d.exempt === d.devices ? 'exempt' : `${d.exempt} exempt`)
  parts.push(d.blocking ? 'sign-ups paused' : 'not blocking sign-ups')
  return parts.join(' · ')
}

/** Admin drawer row: "Device ban" summary, with exempt / clear for manage_safety (owner). */
export function DeviceBan({ me, user }: { me: Me; user: AdminUser }) {
  const [state, setState] = useState<DeviceState | null>(null)
  const [busy, setBusy] = useState(false)
  const permitted = can(me, 'manage_safety')

  useEffect(() => {
    let live = true
    req<{ devices?: DeviceState | null }>('GET', `/admin/users/${user.id}`)
      .then((r) => { if (live && r.devices) setState(r.devices) })
      .catch(() => undefined)
    return () => { live = false }
  }, [user.id, user.bannedAt, user.suspendedUntil])

  if (!state) return null

  const act = async (action: DeviceAction) => {
    setBusy(true)
    try {
      const r = await req<{ devices: DeviceState }>('POST', `/admin/users/${user.id}/devices`, { action })
      setState(r.devices)
      toast.success(action === 'clear' ? 'Device links cleared' : action === 'exempt' ? 'Devices exempted' : 'Device exemption removed')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const allExempt = state.devices > 0 && state.exempt === state.devices
  return (
    <section className="drawer-section admin-general" aria-label="Device ban" data-testid="admin-device-ban">
      <div>
        <h4>Device ban</h4>
        <span className="ag-state" data-testid="admin-device-state">{label(state)}</span>
      </div>
      {permitted && state.devices > 0 && (
        <div className="row" style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void act(allExempt ? 'unexempt' : 'exempt')}
            title="Exempt devices are ignored when checking new sign-ups">
            {allExempt ? 'Remove exemption' : 'Exempt'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void act('clear')}
            title="Forget every device this account was used on">
            Clear
          </button>
        </div>
      )}
    </section>
  )
}
