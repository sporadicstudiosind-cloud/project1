import { useEffect, useState } from 'react'
import { errorMessage, req } from '../../api'
import { confirmDialog, toast } from '../../ui'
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
      {permitted && <DeviceBlock user={user} devices={state.devices} />}
    </section>
  )
}

// ---- device ban ---- (escalation: block the devices outright from register, login and sessions). Owner (manage_safety).
interface DeviceBanState { banned: number; reason: string; expiresAt: number | null; alts: { id: number; username: string }[] }
type Duration = 'forever' | '7' | '30'

function DeviceBlock({ user, devices }: { user: AdminUser; devices: number }) {
  const [info, setInfo] = useState<DeviceBanState | null>(null)
  const [reason, setReason] = useState('')
  const [duration, setDuration] = useState<Duration>('forever')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    req<{ deviceBan: DeviceBanState }>('GET', `/admin/users/${user.id}/device-ban`)
      .then((r) => { if (live) setInfo(r.deviceBan) })
      .catch(() => undefined)
    return () => { live = false }
  }, [user.id, devices])

  if (!info) return null

  const ban = async (targetId: number, name: string) => {
    const ok = await confirmDialog({
      title: `Ban ${name}'s devices?`,
      body: 'Every device this account was used on will be blocked from signing up, signing in and using SillyChat, and every account on those devices is signed out now.',
      confirmLabel: 'Ban devices',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await req<{ deviceBan: DeviceBanState }>('POST', `/admin/users/${targetId}/device-ban`, {
        reason: reason.trim() || undefined,
        days: duration === 'forever' ? null : Number(duration),
      })
      if (targetId === user.id) setInfo(r.deviceBan)
      else setInfo(await req<{ deviceBan: DeviceBanState }>('GET', `/admin/users/${user.id}/device-ban`).then((x) => x.deviceBan))
      toast.success(`Devices of ${name} banned`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const unban = async () => {
    setBusy(true)
    try {
      const r = await req<{ deviceBan: DeviceBanState }>('DELETE', `/admin/users/${user.id}/device-ban`)
      setInfo(r.deviceBan)
      toast.success('Device ban lifted')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const status = info.banned
    ? `${info.banned} device${info.banned === 1 ? '' : 's'} blocked ${info.expiresAt ? `until ${new Date(info.expiresAt).toLocaleDateString()}` : 'forever'}${info.reason ? ` · ${info.reason}` : ''}`
    : 'Devices not blocked'
  return (
    <div style={{ width: '100%', display: 'grid', gap: 8 }} data-testid="admin-device-block">
      <span className="ag-state" data-testid="admin-device-block-state">{status}</span>
      {info.banned === 0 && devices > 0 && (
        <>
          {user.bannedAt != null && (
            <div className="row" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} data-testid="admin-device-ban-suggest">
              <span className="ag-state">This account is banned. If they keep coming back on new accounts, block the device too.</span>
              <button type="button" className="btn small danger" disabled={busy} onClick={() => void ban(user.id, user.username)}>
                Also ban their device
              </button>
            </div>
          )}
          <div className="row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input className="input" aria-label="Device ban reason (optional)" placeholder="Reason (optional)" maxLength={500}
              value={reason} onChange={(e) => setReason(e.target.value)} style={{ flex: '1 1 160px' }} />
            <select className="input" aria-label="Device ban duration" value={duration}
              onChange={(e) => setDuration(e.target.value as Duration)} style={{ flex: '0 0 auto' }}>
              <option value="forever">Forever</option>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
            </select>
            <button type="button" className="btn danger" disabled={busy} onClick={() => void ban(user.id, user.username)}
              data-testid="admin-device-ban-button">
              Ban this user's devices
            </button>
          </div>
        </>
      )}
      {info.banned > 0 && (
        <div className="row" style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void unban()} data-testid="admin-device-unban">
            Unban devices
          </button>
        </div>
      )}
      <div data-testid="admin-device-alts">
        <span className="ag-state">
          {info.alts.length ? 'Other accounts seen on the same devices:' : 'No other accounts seen on these devices'}
        </span>
        {info.alts.length > 0 && (
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {info.alts.map((a) => (
              <li key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                <span>@{a.username}</span>
                <button type="button" className="btn small" disabled={busy} onClick={() => void ban(a.id, a.username)}>
                  Ban devices
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
// ---- end device ban ----
