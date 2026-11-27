import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { customRolesApi, type CustomRole, type CustomRoleInput, type CustomRolePerk, type CustomRolesResponse } from '../../adminApi'
import type { CustomRoleStatKey, Me } from '../../types'
import { confirmDialog } from '../../ui'
import { CustomRoleBadges, RoleBadgeItem, safeColor } from '../roles/CustomRoleBadges'
import { PERMISSION_LABEL, can } from './access'
import { AREAS, DESCRIPTIONS } from './RolesTab'
import { Guard, Notice, useLoader, useNotice } from './shared'

// Custom roles page (People group). Owner by default (manage_custom_roles); holders of assign_custom_roles see it
// read-only. Left: the role list in display order (drag or the arrow buttons; owner/admin only). Right: the editor.

const EMOJI = ['⭐', '🌟', '💎', '👑', '🛡️', '🛟', '🔥', '⚡', '🌈', '🎨', '🎮', '🎵', '📚', '🧪', '🧠', '💬', '🤝', '🌱', '🍀', '🐱', '🦊', '🐸', '🚀', '🎉', '❤️', '✨', '☕', '🏆']
const SWATCHES = ['#e11d48', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#64748b', '#0f766e']

const PERK_COPY: Record<CustomRolePerk, { title: string; blurb: (l: CustomRolesResponse['limits']) => string }> = {
  custom_name_color: { title: 'Coloured name', blurb: () => 'Shows the role colour on the name too. Off: only the badge is coloured.' },
  bypass_slow_mode: { title: 'Skip slow mode', blurb: () => 'Can post in slow-mode chats without waiting.' },
  longer_messages: { title: 'Longer messages', blurb: (l) => `Messages up to ${l.messageMaxLong.toLocaleString()} characters instead of ${l.messageMax.toLocaleString()}.` },
  bigger_uploads: { title: 'Bigger uploads', blurb: (l) => `Files up to ${mb(l.uploadMaxBig)} instead of ${mb(l.uploadMax)}.` },
}
const STAT_COPY: Record<CustomRoleStatKey, string> = {
  member_since: 'Member since',
  messages_sent: 'Messages sent',
  reactions_received: 'Reactions received',
  themes_unlocked: 'Themes unlocked',
  days_active: 'Days active',
}
const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`
const OWNER_ONLY = ['manage_permissions', 'manage_safety', 'transfer_ownership']

interface Draft {
  name: string
  symbol: string
  color: string
  permissions: Set<string>
  perks: Record<CustomRolePerk, boolean>
  stats: Set<CustomRoleStatKey>
}
const NO_PERKS: Record<CustomRolePerk, boolean> = { bypass_slow_mode: false, longer_messages: false, bigger_uploads: false, custom_name_color: false }
const blank = (): Draft => ({ name: '', symbol: '⭐', color: '#6366f1', permissions: new Set(), perks: { ...NO_PERKS }, stats: new Set() })
const fromRole = (r: CustomRole): Draft => ({
  name: r.name, symbol: r.symbol, color: r.color, permissions: new Set(r.permissions), perks: { ...NO_PERKS, ...r.perks }, stats: new Set(r.stats),
})
const toInput = (d: Draft, order: { grantable: string[]; stats: CustomRoleStatKey[] }): CustomRoleInput => ({
  name: d.name.trim(), symbol: d.symbol.trim(), color: d.color,
  permissions: order.grantable.filter((k) => d.permissions.has(k)), perks: d.perks, stats: order.stats.filter((k) => d.stats.has(k)),
})
const same = (a: Draft, b: Draft) => JSON.stringify([...Object.entries(a)].map(([k, v]) => [k, v instanceof Set ? [...v].sort() : v]))
  === JSON.stringify([...Object.entries(b)].map(([k, v]) => [k, v instanceof Set ? [...v].sort() : v]))
const graphemes = (s: string) => {
  try { return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length } catch { return [...s].length }
}

export function CustomRolesTab({ me, onDirtyChange }: { me: Me; onDirtyChange: (dirty: boolean) => void }) {
  const data = useLoader(() => customRolesApi.list(), [])
  const [roles, setRoles] = useState<CustomRole[]>([])
  const [selected, setSelected] = useState<number | 'new' | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragId, setDragId] = useState<number | null>(null)
  const { notice, ok, fail, setNotice } = useNotice()
  const nameRef = useRef<HTMLInputElement>(null)

  const canManage = can(me, 'manage_custom_roles')
  const siteAdmin = me.role === 'owner' || me.role === 'admin'
  const canReorder = canManage && siteAdmin
  const mine = useMemo(() => new Set(me.role === 'owner' ? [...(data.data?.grantable ?? [])] : me.permissions ?? []), [me, data.data])
  const top = data.data?.myTopPosition ?? null

  useEffect(() => {
    if (!data.data) return
    setRoles(data.data.roles)
    setSelected((cur) => (cur === 'new' || (cur != null && data.data!.roles.some((r) => r.id === cur)) ? cur : data.data!.roles[0]?.id ?? null))
  }, [data.data])

  const current = typeof selected === 'number' ? roles.find((r) => r.id === selected) ?? null : null
  const base = selected === 'new' ? blank() : current ? fromRole(current) : null
  // Reset the draft when the selection (or its server copy) changes.
  useEffect(() => {
    setDraft(selected === 'new' ? blank() : current ? fromRole(current) : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, current?.id, JSON.stringify(current)])

  const dirty = !!draft && !!base && (selected === 'new' || !same(draft, base))
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  if (data.error && !data.data) return <div className="form-error">{data.error}</div>
  if (!data.data) return <div className="muted-text">Loading custom roles...</div>
  const info = data.data

  /** Below owner/admin, only roles under your own highest custom role can be changed. */
  const editable = (r: CustomRole | null) => canManage && (siteAdmin || (r == null) || (top != null && r.position < top))
  const lockReason = !canManage ? 'Needs the "Manage custom roles" permission.' : current && !editable(current) ? 'Only roles below your own highest role can be changed.' : null
  const editorLocked = !!lockReason && selected !== 'new'

  const pick = async (next: number | 'new') => {
    if (next === selected) return
    if (dirty && !(await confirmDialog({ title: 'Discard unsaved changes?', body: 'This role has changes that are not saved yet.', confirmLabel: 'Discard', danger: true }))) return
    setNotice(null)
    setSelected(next)
    if (next === 'new') setTimeout(() => nameRef.current?.focus(), 0)
  }

  const save = async () => {
    if (!draft) return
    setBusy(true)
    setNotice(null)
    try {
      const input = toInput(draft, { grantable: info.grantable, stats: info.stats })
      if (selected === 'new') {
        const { role } = await customRolesApi.create(input)
        ok(`Role "${role.name}" created.`)
        setSelected(role.id)
      } else if (current) {
        await customRolesApi.update(current.id, input)
        ok('Role saved. Holders see the change straight away.')
      }
      data.reload()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!current) return
    const n = current.memberCount
    const yes = await confirmDialog({
      title: `Delete the ${current.name} role?`,
      body: n ? `${n} ${n === 1 ? 'person loses' : 'people lose'} this role, with its badge, permissions and perks. This cannot be undone.` : 'Nobody holds it yet. This cannot be undone.',
      confirmLabel: 'Delete role',
      danger: true,
    })
    if (!yes) return
    setBusy(true)
    try {
      await customRolesApi.remove(current.id)
      ok(`Role "${current.name}" deleted.`)
      setSelected(null)
      data.reload()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const persistOrder = async (next: CustomRole[]) => {
    const prev = roles
    setRoles(next)
    try {
      const res = await customRolesApi.reorder(next.map((r) => r.id))
      setRoles(res.roles)
    } catch (err) {
      setRoles(prev)
      fail(err)
    }
  }
  const move = (id: number, delta: number) => {
    const i = roles.findIndex((r) => r.id === id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= roles.length) return
    const next = [...roles]
    ;[next[i], next[j]] = [next[j], next[i]]
    void persistOrder(next)
  }
  const onDrop = (e: DragEvent, targetId: number) => {
    e.preventDefault()
    if (dragId == null || dragId === targetId) return
    const next = roles.filter((r) => r.id !== dragId)
    const at = next.findIndex((r) => r.id === targetId)
    next.splice(at, 0, roles.find((r) => r.id === dragId)!)
    setDragId(null)
    void persistOrder(next)
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d))
  const toggleIn = <T,>(key: 'permissions' | 'stats', value: T) =>
    setDraft((d) => {
      if (!d) return d
      const next = new Set(d[key] as Set<T>)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return { ...d, [key]: next }
    })

  const nameError = draft && draft.name.trim().length === 0 ? 'Give the role a name.' : null
  const symbolError = draft && (draft.symbol.trim().length === 0 ? 'Pick a symbol.' : graphemes(draft.symbol.trim()) > info.caps.symbol ? `At most ${info.caps.symbol} characters.` : null)
  const atCap = roles.length >= info.caps.total
  const canSave = !!draft && dirty && !nameError && !symbolError && !busy && (selected === 'new' ? canManage : editable(current))
  const preview = draft ? { id: current?.id ?? 0, name: draft.name.trim() || 'New role', symbol: draft.symbol.trim() || '?', color: safeColor(draft.color) ?? '#6366f1' } : null

  return (
    <div className="admin-stack cr-page" data-testid="admin-custom-roles">
      {!canManage && (
        <div className="admin-warning" role="note">
          Read-only for you. You can give these roles to people from the Users page; changing them needs the "Manage custom roles" permission.
        </div>
      )}
      <Notice notice={notice} />
      <div className="cr-layout">
        <section className="admin-panel cr-list-panel" aria-labelledby="cr-list-title">
          <div className="panel-head">
            <div>
              <h3 id="cr-list-title">Roles</h3>
              <p className="help-text">
                {roles.length}/{info.caps.total} · top shows first{canReorder ? ' · drag to reorder' : ''}
              </p>
            </div>
            {canManage && (
              <Guard allowed={!atCap} reason={atCap ? `You already have ${info.caps.total} roles.` : null}>
                <button type="button" className="btn primary small" data-testid="cr-new" disabled={atCap || busy} onClick={() => void pick('new')}>
                  New role
                </button>
              </Guard>
            )}
          </div>
          {roles.length === 0 && selected !== 'new' && (
            <p className="muted-text cr-empty">No custom roles yet. {canManage ? 'Create one to give people a badge, a colour, extra powers or perks.' : ''}</p>
          )}
          <ol className="cr-list" aria-label="Custom roles, highest first">
            {selected === 'new' && preview && (
              <li className="cr-item is-selected" aria-current="true">
                <span className="cr-item-main">
                  <RoleBadgeItem role={preview} />
                  <span className="cr-item-name">{preview.name}</span>
                </span>
                <span className="cr-item-meta">unsaved</span>
              </li>
            )}
            {roles.map((r, i) => (
              <li
                key={r.id}
                className={`cr-item${selected === r.id ? ' is-selected' : ''}${dragId === r.id ? ' is-dragging' : ''}`}
                data-testid="cr-item"
                draggable={canReorder}
                onDragStart={() => setDragId(r.id)}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => { if (canReorder && dragId != null) e.preventDefault() }}
                onDrop={(e) => onDrop(e, r.id)}
              >
                <button type="button" className="cr-item-main" aria-current={selected === r.id || undefined} onClick={() => void pick(r.id)}>
                  {canReorder && <span className="cr-grip" aria-hidden="true">⋮⋮</span>}
                  <RoleBadgeItem role={r} />
                  <span className="cr-item-name" style={r.perks.custom_name_color ? ({ '--cr-name': r.color } as CSSProperties) : undefined}>
                    <span className={r.perks.custom_name_color ? 'cr-name' : undefined}>{r.name}</span>
                  </span>
                </button>
                <span className="cr-item-meta" aria-label={`${r.memberCount} holders`}>{r.memberCount}</span>
                {canReorder && (
                  <span className="cr-move">
                    <button type="button" className="btn small ghost" aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => move(r.id, -1)}>↑</button>
                    <button type="button" className="btn small ghost" aria-label={`Move ${r.name} down`} disabled={i === roles.length - 1} onClick={() => move(r.id, 1)}>↓</button>
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>

        {draft && preview ? (
          <section className="admin-panel cr-editor" aria-labelledby="cr-editor-title" data-testid="cr-editor">
            <div className="panel-head">
              <h3 id="cr-editor-title">{selected === 'new' ? 'New role' : `Edit ${current?.name ?? 'role'}`}</h3>
              {current && <span className="muted-text">{current.memberCount} {current.memberCount === 1 ? 'person' : 'people'}</span>}
            </div>
            {editorLocked && <div className="admin-warning" role="note">{lockReason}</div>}

            <fieldset className="perm-fieldset cr-fieldset" disabled={editorLocked || busy}>
              <div className="cr-look">
                <div className="cr-look-fields">
                  <label className="field">
                    <span className="label">Name</span>
                    <input ref={nameRef} className="input" data-testid="cr-name" maxLength={info.caps.name} value={draft.name} placeholder="e.g. Helper" onChange={(e) => set({ name: e.target.value })} aria-invalid={!!nameError || undefined} />
                    <span className="help-text">Up to {info.caps.name} characters.</span>
                  </label>
                  <div className="field">
                    <label className="label" htmlFor="cr-symbol">Symbol</label>
                    <input id="cr-symbol" className="input cr-symbol-input" data-testid="cr-symbol" value={draft.symbol} maxLength={16} onChange={(e) => set({ symbol: e.target.value })} aria-invalid={!!symbolError || undefined} aria-describedby="cr-symbol-hint" />
                    <span id="cr-symbol-hint" className={symbolError ? 'ux2-field-error' : 'help-text'}>{symbolError ?? `An emoji or up to ${info.caps.symbol} characters.`}</span>
                    <div className="cr-emoji-grid" role="group" aria-label="Pick an emoji">
                      {EMOJI.map((em) => (
                        <button key={em} type="button" className={`cr-emoji${draft.symbol === em ? ' is-on' : ''}`} aria-pressed={draft.symbol === em} aria-label={`Use ${em}`} onClick={() => set({ symbol: em })}>
                          {em}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field">
                    <span className="label" id="cr-color-label">Colour</span>
                    <div className="cr-colors" role="group" aria-labelledby="cr-color-label">
                      <input type="color" className="cr-color-input" data-testid="cr-color" aria-label="Custom colour" value={draft.color} onChange={(e) => set({ color: e.target.value.toLowerCase() })} />
                      {SWATCHES.map((c) => (
                        <button key={c} type="button" className={`cr-swatch${draft.color === c ? ' is-on' : ''}`} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={draft.color === c} onClick={() => set({ color: c })} />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="cr-preview" aria-label="Preview" data-testid="cr-preview">
                  <span className="cr-preview-title">Preview</span>
                  <div className="cr-preview-msg">
                    <span className="cr-preview-avatar" aria-hidden="true">{(me.displayName || '?').slice(0, 1).toUpperCase()}</span>
                    <div>
                      <div className="cr-preview-head">
                        <span className={`cr-preview-name${draft.perks.custom_name_color ? ' cr-name' : ''}`} style={draft.perks.custom_name_color ? ({ '--cr-name': preview.color } as CSSProperties) : undefined}>
                          {me.displayName}
                        </span>
                        <CustomRoleBadges roles={[preview]} />
                        <span className="cr-preview-time">12:34</span>
                      </div>
                      <div className="cr-preview-body">Hi everyone!</div>
                    </div>
                  </div>
                  <div className="cr-preview-chip"><RoleBadgeItem role={preview} variant="chip" /></div>
                </div>
              </div>

              <div className="cr-section">
                <h4>Permissions</h4>
                <p className="help-text">
                  Admin console powers for everyone holding this role, on top of their own role. Used on someone else, they only reach plain users
                  whose highest custom role is below this one, never mods, admins or the owner. You can only grant what you hold yourself.
                </p>
                {AREAS.map((area) => {
                  const keys = area.keys.filter((k) => info.grantable.includes(k))
                  if (!keys.length) return null
                  return (
                    <div key={area.id} className="perm-area cr-perm-area" role="group" aria-label={area.title}>
                      <div className="perm-area-head">
                        <h4>{area.title}</h4>
                        <span className="muted-text">{area.blurb}</span>
                      </div>
                      {keys.map((key) => {
                        const held = mine.has(key) || draft.permissions.has(key)
                        const missingReason = !mine.has(key) && !draft.permissions.has(key) ? 'You can only grant permissions you hold yourself.' : null
                        return (
                          <label key={key} className="cr-check-row" data-testid={`cr-perm-${key}`}>
                            <Guard allowed={held} reason={missingReason}>
                              <input type="checkbox" className="perm-check" checked={draft.permissions.has(key)} disabled={!held} onChange={() => toggleIn('permissions', key)} />
                            </Guard>
                            <span className="perm-text">
                              <span className="label">{PERMISSION_LABEL[key] ?? key}</span>
                              <span className="help-text">{DESCRIPTIONS[key] ?? ''}</span>
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  )
                })}
                <div className="cr-owner-only muted-text">
                  Never grantable: {OWNER_ONLY.map((k) => PERMISSION_LABEL[k]?.replace(' (owner only)', '') ?? k).join(', ')}.
                </div>
              </div>

              <div className="cr-section">
                <h4>Perks</h4>
                <div className="cr-perks">
                  {info.perks.map((p) => (
                    <label key={p} className="toggle-row cr-perk" data-testid={`cr-perk-${p}`}>
                      <input type="checkbox" className="perm-check" checked={!!draft.perks[p]} onChange={() => set({ perks: { ...draft.perks, [p]: !draft.perks[p] } })} />
                      <span className="perm-text">
                        <span className="label">{PERK_COPY[p]?.title ?? p}</span>
                        <span className="help-text">{PERK_COPY[p]?.blurb(info.limits) ?? ''}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="cr-section">
                <h4>Profile stats</h4>
                <p className="help-text">Shown publicly on the profile card of everyone holding this role.</p>
                <div className="cr-stats">
                  {info.stats.map((k) => (
                    <label key={k} className={`atg-chip cr-stat-chip${draft.stats.has(k) ? ' is-on' : ''}`} data-testid={`cr-stat-${k}`}>
                      <input type="checkbox" className="sr-only" checked={draft.stats.has(k)} onChange={() => toggleIn('stats', k)} />
                      {STAT_COPY[k] ?? k}
                      {draft.stats.has(k) && <span aria-hidden="true"> ✓</span>}
                    </label>
                  ))}
                </div>
              </div>
            </fieldset>

            <div className="btn-row cr-actions">
              {canManage && (
                <button type="button" className="btn primary" data-testid="cr-save" disabled={!canSave} onClick={() => void save()}>
                  {busy ? 'Saving...' : selected === 'new' ? 'Create role' : 'Save role'}
                </button>
              )}
              {dirty && selected !== 'new' && (
                <button type="button" className="btn" onClick={() => base && setDraft(base)} disabled={busy}>Discard</button>
              )}
              {selected === 'new' && (
                <button type="button" className="btn" onClick={() => setSelected(roles[0]?.id ?? null)} disabled={busy}>Cancel</button>
              )}
              {current && canManage && (
                <Guard allowed={editable(current)} reason={lockReason}>
                  <button type="button" className="btn danger cr-delete" data-testid="cr-delete" disabled={busy || !editable(current)} onClick={() => void remove()}>
                    Delete role
                  </button>
                </Guard>
              )}
            </div>
          </section>
        ) : (
          <section className="admin-panel cr-editor cr-editor-empty">
            <p className="muted-text">{canManage ? 'Pick a role to edit, or create a new one.' : 'Pick a role to see what it grants.'}</p>
          </section>
        )}
      </div>
    </div>
  )
}
