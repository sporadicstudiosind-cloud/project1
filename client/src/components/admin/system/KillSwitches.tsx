import { useEffect, useState } from 'react'
import { req, errorMessage } from '../../../api'
import { confirmDialog, toast } from '../../../ui'
import { Section } from '../analytics/parts'

// ---- kill switches ---- Owner/site-admin emergency toggles (all stored as settings; staff are never blocked).
type S = { chats_frozen?: boolean; dms_locked?: boolean; registration_mode?: string; maintenance_mode?: boolean; owner_override?: boolean }

const SWITCHES: { key: keyof S; label: string; help: string; on?: unknown; off?: unknown }[] = [
  { key: 'chats_frozen', label: 'Freeze all chats', help: 'Only staff can send messages.' },
  { key: 'dms_locked', label: 'Lock DMs', help: 'Non-staff cannot start or send direct messages.' },
  { key: 'registration_mode', label: 'Pause sign-ups', help: 'Nobody new can register.', on: 'closed', off: 'open' },
  { key: 'maintenance_mode', label: 'Maintenance mode', help: 'Shows the maintenance screen to non-staff.' },
  { key: 'owner_override', label: 'Owner override', help: 'You skip length caps and word filters (slow mode, flood and AI checks already skip you).' },
]

export function KillSwitches({ isOwner }: { isOwner: boolean }) {
  const [s, setS] = useState<S | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => { req<S>('GET', '/admin/settings').then(setS, (e) => toast.error(errorMessage(e))) }, [])
  if (!s) return null
  const isOn = (w: (typeof SWITCHES)[number]) => (w.on !== undefined ? s[w.key] === w.on : s[w.key] === true)

  const flip = async (w: (typeof SWITCHES)[number]) => {
    if (!(w.key in s)) return
    const next = !isOn(w)
    const value = w.on !== undefined ? (next ? w.on : w.off) : next
    setBusy(w.key)
    try { setS(await req<S>('PATCH', '/admin/settings', { [w.key]: value })); toast.success(`${w.label}: ${next ? 'on' : 'off'}`) } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }
  const logoutAll = async () => {
    if (!(await confirmDialog({ title: 'Sign everyone out?', body: 'Every account except yours is signed out on all devices.', confirmLabel: 'Sign everyone out', danger: true }))) return
    setBusy('logout')
    try { const r = await req<{ accounts: number }>('POST', '/admin/kill/logout-all'); toast.success(`Signed out ${r.accounts} accounts`) } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }

  return (
    <Section title="Kill switches">
      <div className="kill-grid" data-testid="kill-switches">
        {SWITCHES.filter((w) => w.key in s && (w.key !== 'owner_override' || isOwner)).map((w) => (
          <label key={w.key} className={`kill-row${isOn(w) ? ' is-on' : ''}`}>
            <input type="checkbox" checked={isOn(w)} disabled={busy !== null} onChange={() => void flip(w)} data-testid={`kill-${w.key}`} />
            <span><strong>{w.label}</strong><small className="muted-text"> {w.help}</small></span>
          </label>
        ))}
        {isOwner && (
          <button type="button" className="btn danger" disabled={busy !== null} onClick={() => void logoutAll()} data-testid="kill-logout-all">
            Sign everyone out
          </button>
        )}
      </div>
    </Section>
  )
}
