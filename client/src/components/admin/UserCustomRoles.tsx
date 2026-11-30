import { useEffect, useState } from 'react'
import { customRolesApi, type CustomRolesResponse } from '../../adminApi'
import { errorMessage } from '../../api'
import type { AdminUser, CustomRoleBadge, Me } from '../../types'
import { toast } from '../../ui'
import { RoleBadgeItem } from '../roles/CustomRoleBadges'
import { can, hierarchyReason } from './access'
import { Guard } from './shared'

/**
 * User drawer: the person's custom roles as chips, with add/remove for holders of assign_custom_roles. Roles granting
 * permissions you lack, or (below owner/admin) positioned at or above your own highest role, are not offered.
 */
export function UserCustomRoles({ me, user, onChanged }: { me: Me; user: AdminUser; onChanged?: (roles: CustomRoleBadge[]) => void }) {
  const [held, setHeld] = useState<CustomRoleBadge[]>(user.customRoles ?? [])
  const [catalog, setCatalog] = useState<CustomRolesResponse | null>(null)
  const [pick, setPick] = useState('')
  const [busy, setBusy] = useState(false)
  const allowedPerm = can(me, 'assign_custom_roles')
  const canSee = allowedPerm || can(me, 'manage_custom_roles')

  useEffect(() => { setHeld(user.customRoles ?? []) }, [user.id, user.customRoles])
  useEffect(() => {
    if (!canSee) return
    customRolesApi.list().then(setCatalog).catch(() => setCatalog(null))
  }, [canSee])

  if (!canSee && held.length === 0) return null

  const self = me.id === user.id
  // Without assign_custom_roles the held roles are listed read-only: no add/remove controls render at all.
  const blocked = self ? (me.role === 'owner' ? null : 'You cannot change your own roles.') : hierarchyReason(me, user)
  const siteAdmin = me.role === 'owner' || me.role === 'admin'
  const mine = new Set(me.role === 'owner' ? catalog?.grantable ?? [] : me.permissions ?? [])
  const top = catalog?.myTopPosition ?? null
  const offerable = (catalog?.roles ?? []).filter((r) =>
    !held.some((h) => h.id === r.id)
    && r.permissions.every((k) => mine.has(k))
    && (siteAdmin || (top != null && r.position < top)))
  const removable = (id: number) => {
    const r = catalog?.roles.find((x) => x.id === id)
    return !!r && (siteAdmin || (top != null && r.position < top))
  }
  const full = held.length >= (catalog?.caps.perUser ?? 10)

  const apply = async (fn: () => Promise<{ customRoles: CustomRoleBadge[] }>, msg: string) => {
    setBusy(true)
    try {
      const res = await fn()
      setHeld(res.customRoles)
      onChanged?.(res.customRoles)
      toast.success(msg)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="drawer-section" aria-labelledby="ucr-h" data-testid="admin-user-custom-roles">
      <h4 id="ucr-h">Custom roles</h4>
      {held.length === 0 && <p className="muted-text">No custom roles.</p>}
      <div className="ucr-chips">
        {held.map((r) => (
          <span key={r.id} className="ucr-chip" data-testid="admin-user-custom-role">
            <RoleBadgeItem role={r} variant="chip" />
            {allowedPerm && !blocked && removable(r.id) && (
              <button type="button" className="ucr-remove" aria-label={`Remove ${r.name}`} disabled={busy}
                onClick={() => void apply(() => customRolesApi.unassign(user.id, r.id), `${r.name} removed from @${user.username}`)}>
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      {allowedPerm && (
        <div className="ucr-add">
          <select className="input" data-testid="admin-user-custom-role-pick" aria-label="Custom role to add" value={pick}
            disabled={!!blocked || busy || full || offerable.length === 0} onChange={(e) => setPick(e.target.value)}>
            <option value="">{offerable.length ? 'Add a role...' : (catalog?.roles.length ? 'No other roles you can give' : 'No custom roles yet')}</option>
            {offerable.map((r) => (
              <option key={r.id} value={r.id}>{r.symbol} {r.name}</option>
            ))}
          </select>
          <Guard allowed={!blocked && !full} reason={blocked ?? (full ? `A person can hold at most ${catalog?.caps.perUser ?? 10} custom roles.` : null)}>
            <button type="button" className="btn small" data-testid="admin-user-custom-role-add" disabled={!pick || busy || !!blocked || full}
              onClick={() => {
                const r = offerable.find((x) => String(x.id) === pick)
                if (!r) return
                setPick('')
                void apply(() => customRolesApi.assign(user.id, r.id), `${r.name} given to @${user.username}`)
              }}>
              Add
            </button>
          </Guard>
        </div>
      )}
    </section>
  )
}
