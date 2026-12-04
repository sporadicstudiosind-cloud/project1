import { useEffect, useRef, useState } from 'react'
import { Button, Input, Switch, TextArea } from '../../../ds'
import { can } from '../../../components/admin/access'
import type { Me } from '../../../types'
import { xApi, type SiteState } from '../api'
import { Card, Chip, NotAvailable, Problem, fmtTime, useConfirm, useLoad, useRun } from '../kit'

const LOCKDOWN: { id: SiteState['lockdown']; label: string; hint: string }[] = [
  { id: 'off', label: 'Open to everyone', hint: 'Normal. Everything works.' },
  { id: 'staff-only', label: 'Staff only', hint: 'Only staff can sign in or chat. Everyone else sees a maintenance message.' },
  { id: 'resting', label: 'Resting (shut down)', hint: 'The whole site shows the "SillyChat is resting" screen to everyone but the owner.' },
]
const prettyKey = (k: string) => k.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())

export function SitePage({ me, go, hasKey, onDirtyChange }: { me: Me; go: (k: string) => void; hasKey: (k: string) => boolean; onDirtyChange?: (d: boolean) => void }) {
  const site = useLoad(() => xApi.site(), [])
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()
  const [draft, setDraft] = useState<SiteState | null>(null)
  useEffect(() => { if (site.data) setDraft(site.data) }, [site.data])

  const d = draft
  const dirty = !!d && !!site.data && JSON.stringify(d) !== JSON.stringify(site.data)
  // Tell the console, so switching page or closing asks before throwing these edits away.
  const dirtyCb = useRef(onDirtyChange); dirtyCb.current = onDirtyChange
  useEffect(() => { dirtyCb.current?.(dirty) }, [dirty])
  useEffect(() => () => dirtyCb.current?.(false), [])
  const save = async () => {
    if (!d || !site.data) return
    const lock = d.lockdown !== site.data.lockdown
    if (lock && d.lockdown !== 'off') {
      const a = await ask({
        title: d.lockdown === 'resting' ? 'Shut the site down?' : 'Switch to staff only?',
        body: d.lockdown === 'resting' ? 'Everyone except you will see the resting screen until you open it again.' : 'Everyone except staff is locked out until you open the site again.',
        confirmLabel: d.lockdown === 'resting' ? 'Shut it down' : 'Staff only', danger: true,
      })
      if (!a) return
    }
    const r = await run(() => xApi.saveSite(d), 'Saved')
    if (r) site.setData(r)
    else site.reload()
  }
  const setKill = (k: string, on: boolean) => d && setDraft({ ...d, killSwitches: { ...d.killSwitches, [k]: on } })

  return (
    <div className="adm-stack">
      {node}
      {site.missing ? <NotAvailable what="Site controls" /> : site.error ? <Problem message={site.error} onRetry={site.reload} /> : !d ? <p className="adm-sub">Loading...</p> : (
        <>
          <Card title="Lockdown" hint="Take the site down for everyone, or only for people who are not staff.">
            <div className="adm-stack" role="radiogroup" aria-label="Lockdown mode">
              {LOCKDOWN.map((o) => (
                <label key={o.id} className="adm-item" style={{ border: '1px solid var(--ds-border)', borderRadius: 'var(--ds-radius-2)', cursor: 'pointer', background: d.lockdown === o.id ? 'var(--ds-accent-tint)' : undefined }}>
                  <input type="radio" name="lockdown" className="adm-check" checked={d.lockdown === o.id} onChange={() => setDraft({ ...d, lockdown: o.id })} />
                  <span className="adm-item-main"><strong>{o.label}</strong><span className="adm-sub">{o.hint}</span></span>
                </label>
              ))}
            </div>
            {d.lockdown !== 'off' && <TextArea label="Message people see" rows={2} maxLength={300} value={d.restingMessage} onChange={(e) => setDraft({ ...d, restingMessage: e.target.value })} hint="Shown on the maintenance or resting screen." />}
          </Card>

          <Card title="Feature kill switches" hint="Turn one feature off for everyone, straight away. Turn it back on any time.">
            {Object.keys(d.killSwitches).length === 0 && <p className="adm-sub">No switches reported by the server.</p>}
            <div className="adm-grid adm-grid--2">
              {Object.entries(d.killSwitches).map(([k, off]) => (
                <div key={k} className="adm-item" style={{ border: '1px solid var(--ds-border)', borderRadius: 'var(--ds-radius-2)' }}>
                  <span className="adm-item-main"><strong>{prettyKey(k)}</strong><span className="adm-sub">{off ? 'Switched off' : 'Working'}</span></span>
                  <Switch checked={!off} onChange={(on) => setKill(k, !on)} aria-label={`${prettyKey(k)} is on`} />
                </div>
              ))}
            </div>
          </Card>

          <Card title="Database budget" hint="The site reads and writes a limited number of database rows each day. Set the cap and when heavy features switch themselves off.">
            <div className="adm-form">
              <Input label="Daily rows cap" type="number" min={0} placeholder="No cap" value={d.dbBudget.dailyRowsCap ?? ''} onChange={(e) => { const n = Math.floor(Number(e.target.value)); setDraft({ ...d, dbBudget: { ...d.dbBudget, dailyRowsCap: n > 0 ? n : null } }) }} hint="Rows read per day. Leave empty for no cap." />
              <label className="adm-stack" style={{ gap: 4 }}>
                <span className="adm-sub">{d.dbBudget.autoDisableAt ? `Rest the site at ${d.dbBudget.autoDisableAt}% of the cap` : 'Never rest automatically'}</span>
                <input type="range" min={49} max={100} step={1} value={d.dbBudget.autoDisableAt ?? 49} aria-label="Rest the site at this percent of the daily cap" onChange={(e) => { const v = Number(e.target.value); setDraft({ ...d, dbBudget: { ...d.dbBudget, autoDisableAt: v < 50 ? null : v } }) }} />
              </label>
            </div>
            <span className="adm-sub">Today's usage is on <button type="button" onClick={() => go('system')} disabled={!hasKey('system')} style={{ all: 'unset', color: 'var(--ds-accent-text)', cursor: hasKey('system') ? 'pointer' : 'default', textDecoration: 'underline' }}>DB usage & health</button>.</span>
          </Card>

          <div className="adm-row">
            <Button disabled={!dirty || busy} loading={busy} onClick={() => void save()} data-testid="admin-site-save">Save site controls</Button>
            {dirty && <Button variant="secondary" onClick={() => setDraft(site.data)}>Undo edits</Button>}
            {dirty && <Chip tone="warn">Unsaved changes</Chip>}
          </div>
        </>
      )}
      {can(me, 'manage_settings') && <p className="adm-sub">Announcements, sign-ups and themes are next to this under Site & look; filters and AI are under Safety; staff limits under People & roles.</p>}
    </div>
  )
}

export function AnnouncePage() {
  const list = useLoad(() => xApi.announcements(), [])
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()
  const [text, setText] = useState('')
  const [kind, setKind] = useState<'banner' | 'popup'>('banner')
  const [starts, setStarts] = useState('')
  const [ends, setEnds] = useState('')
  const ts = (v: string) => (v ? new Date(v).getTime() : null)
  const bad = ends && starts && new Date(ends) <= new Date(starts)
  const add = async () => {
    const r = await run(() => xApi.addAnnouncement({ text: text.trim(), kind, startsAt: ts(starts), endsAt: ts(ends) }), 'Scheduled')
    if (r !== undefined) { setText(''); setStarts(''); setEnds(''); list.reload() }
  }
  const remove = async (id: number) => {
    const a = await ask({ title: 'Delete this announcement?', body: 'It disappears for everyone, even if it is showing right now.', confirmLabel: 'Delete', danger: true })
    if (a) { const r = await run(() => xApi.deleteAnnouncement(id), 'Deleted'); if (r !== undefined) list.reload() }
  }
  const now = Date.now()
  return (
    <Card title="Schedule a banner or pop-up" hint="Leave the start empty to show it now, and the end empty to keep it until you delete it.">
      {node}
      {list.missing ? <NotAvailable what="The announcement scheduler" /> : (
        <>
          <TextArea label="What should it say?" rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="adm-form">
            <label className="adm-stack" style={{ gap: 4 }}><span className="adm-sub">Style</span>
              <select className="adm-select" value={kind} onChange={(e) => setKind(e.target.value as 'banner' | 'popup')}><option value="banner">Banner at the top</option><option value="popup">Pop-up</option></select>
            </label>
            <Input label="Starts" type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} />
            <Input label="Ends" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} error={bad ? 'Pick a time after the start.' : undefined} />
            <Button disabled={busy || !text.trim() || !!bad} onClick={() => void add()} data-testid="admin-announce-schedule">Schedule it</Button>
          </div>
          {list.error && <Problem message={list.error} onRetry={list.reload} />}
          <div className="adm-list">
            {(list.data?.announcements ?? []).map((a) => {
              const live = (!a.startsAt || a.startsAt <= now) && (!a.endsAt || a.endsAt > now)
              const over = !!a.endsAt && a.endsAt <= now
              return (
                <div key={a.id} className="adm-item">
                  <div className="adm-item-main"><strong>{a.text}</strong><span className="adm-sub">{a.kind === 'banner' ? 'Banner' : 'Pop-up'} · {a.startsAt ? fmtTime(a.startsAt) : 'now'} to {a.endsAt ? fmtTime(a.endsAt) : 'until deleted'}</span></div>
                  <Chip tone={live ? 'success' : over ? 'neutral' : 'accent'}>{live ? 'Showing' : over ? 'Finished' : 'Scheduled'}</Chip>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(a.id)}>Delete</Button>
                </div>
              )
            })}
            {list.data && list.data.announcements.length === 0 && <div className="adm-item"><span className="adm-sub">Nothing scheduled.</span></div>}
          </div>
        </>
      )}
    </Card>
  )
}
