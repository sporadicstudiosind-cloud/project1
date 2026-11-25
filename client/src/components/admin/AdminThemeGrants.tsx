import { useEffect, useState } from 'react'
import { errorMessage, req } from '../../api'
import { fetchThemes, SWATCH, type ThemeInfo } from '../../palette'
import { toast } from '../../ui'
import type { AdminUser, Me } from '../../types'
import { canActOn } from './access'

/** Staff-only: unlock locked themes for a user, regardless of their progress. Owner/admin; hierarchy applies. */
export function AdminThemeGrants({ me, user }: { me: Me; user: AdminUser }) {
  const [catalog, setCatalog] = useState<ThemeInfo[]>([])
  const [granted, setGranted] = useState<string[]>(user.grantedThemes ?? [])
  const [busy, setBusy] = useState<string | null>(null)
  const staffOk = me.role === 'owner' || me.role === 'admin'
  const allowed = staffOk && (me.id === user.id ? me.role === 'owner' : canActOn(me, user))

  useEffect(() => { setGranted(user.grantedThemes ?? []) }, [user.id, user.grantedThemes])
  useEffect(() => {
    if (!staffOk) return
    fetchThemes().then((s) => setCatalog(s.themes.filter((t) => t.requirement))).catch(() => setCatalog([]))
  }, [staffOk])

  if (!staffOk) return null

  const toggle = async (t: ThemeInfo) => {
    const next = !granted.includes(t.id)
    setBusy(t.id)
    try {
      const res = await req<{ grantedThemes: string[] }>('POST', `/admin/users/${user.id}/themes`, { themeId: t.id, granted: next })
      setGranted(res.grantedThemes)
      toast.success(next ? `${t.name} unlocked for @${user.username}` : `${t.name} revoked for @${user.username}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="drawer-section" aria-label="Theme unlocks" data-testid="admin-theme-grants">
      <h4>Theme unlocks</h4>
      <p className="muted-text">Unlock a locked theme for this user without them earning it.</p>
      <div className="atg-chips">
        {catalog.map((t) => {
          const on = granted.includes(t.id)
          const sw = SWATCH[t.id] ?? SWATCH.bubblegum
          return (
            <button
              key={t.id}
              type="button"
              className={`atg-chip${on ? ' is-on' : ''}`}
              data-testid={`admin-theme-grant-${t.id}`}
              aria-pressed={on}
              title={t.requirement?.label}
              disabled={!allowed || busy !== null}
              onClick={() => void toggle(t)}
            >
              <span className="atg-sw" aria-hidden="true" style={{ background: `linear-gradient(135deg, ${sw[0]} 0 45%, ${sw[2]} 45% 75%, ${sw[3]} 75%)` }} />
              {t.name}
              {on && <span aria-hidden="true"> ✓</span>}
            </button>
          )
        })}
      </div>
    </section>
  )
}
