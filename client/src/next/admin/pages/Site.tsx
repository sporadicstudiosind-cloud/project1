import { useEffect, useRef, useState } from 'react'
import { Button, Input, Switch, TextArea } from '../../../ds'
import { xApi, type SiteState } from '../api'
import { Card, Chip, NotAvailable, Problem, useConfirm, useLoad, useRun } from '../kit'

const LOCKDOWN: { id: SiteState['lockdown']; label: string; hint: string }[] = [
  { id: 'off', label: 'Open to everyone', hint: 'Normal. Everything works.' },
  { id: 'staff-only', label: 'Staff only', hint: 'Everyone can still read, but only staff can send messages.' },
  { id: 'resting', label: 'Resting (shut down)', hint: 'The whole site shows the "SillyChat is resting" screen to everyone but staff.' },
]
const KILL: Record<string, string> = { uploads: 'Photos & files', gifs: 'GIFs', polls: 'Polls', dms: 'Direct messages', ai: 'AI checks', calls: 'Voice calls' }
const prettyKey = (k: string) => KILL[k] ?? k.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())

export function SitePage({ go, hasKey, onDirtyChange }: { go: (k: string) => void; hasKey: (k: string) => boolean; onDirtyChange?: (d: boolean) => void }) {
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
        body: d.lockdown === 'resting' ? 'Everyone except staff will see the resting screen until you open it again.' : 'People can still read, but only staff can send messages until you open the site again.',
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
          <Card title="Lockdown" hint="Rest the whole site, or let only staff write.">
            <div className="adm-stack" role="radiogroup" aria-label="Lockdown mode">
              {LOCKDOWN.map((o) => (
                <label key={o.id} className="adm-item" style={{ border: '1px solid var(--ds-border)', borderRadius: 'var(--ds-radius-2)', cursor: 'pointer', background: d.lockdown === o.id ? 'var(--ds-accent-tint)' : undefined }}>
                  <input type="radio" name="lockdown" className="adm-check" checked={d.lockdown === o.id} onChange={() => setDraft({ ...d, lockdown: o.id })} />
                  <span className="adm-item-main"><strong>{o.label}</strong><span className="adm-sub">{o.hint}</span></span>
                </label>
              ))}
            </div>
            {d.lockdown !== 'off' && <TextArea label="Message people see" rows={2} maxLength={300} value={d.restingMessage} onChange={(e) => setDraft({ ...d, restingMessage: e.target.value })} hint="Shown on the resting screen." />}
          </Card>

          <Card title="Switch a feature off" hint="Turn one feature off for everyone, straight away. Turn it back on any time.">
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
            <span className="adm-sub">Today's usage is on <button type="button" onClick={() => go('system')} disabled={!hasKey('system')} style={{ all: 'unset', color: 'var(--ds-accent-text)', cursor: hasKey('system') ? 'pointer' : 'default', textDecoration: 'underline' }}>Database usage</button>.</span>
          </Card>

          <div className={dirty ? 'adm-bulkbar' : 'adm-row'}>
            <Button disabled={!dirty || busy} loading={busy} onClick={() => void save()} data-testid="admin-site-save">Save site controls</Button>
            {dirty && <Button variant="secondary" onClick={() => setDraft(site.data)}>Undo edits</Button>}
            {dirty && <Chip tone="warn">Unsaved changes</Chip>}
          </div>
        </>
      )}
    </div>
  )
}
