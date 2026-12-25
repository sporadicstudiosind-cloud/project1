import { useEffect, useMemo, useState } from 'react'
import { Avatar, Button, Dialog, Icon, Input, Switch } from '../../../ds'
import { actionLine } from '../../../components/admin/ux2/auditFormat'
import { PERMISSION_LABEL, ROLE_LABEL } from '../../../components/admin/access'
import { onStaffRequest } from '../../../powers'
import { setStaffWaiting } from '../../../staffWaiting'
import { useAppState } from '../../../hooks'
import { ownerApi, type ApprovalKind, type DayEntry, type Loan, type PowerPerson, type StaffRequest } from '../api'
import { Card, Chip, Problem, ago, useConfirm, useLoad, useRun } from '../kit'

const APPROVAL: { id: ApprovalKind; label: string; hint: string }[] = [
  { id: 'ban', label: 'Bans', hint: 'Mutes still work right away, so staff can stop trouble while you are gone.' },
  { id: 'role', label: 'Role changes', hint: 'Making or removing mods and trial mods.' },
  { id: 'delete', label: 'Deleting chats and accounts', hint: 'A deleted chat is gone for good. Accounts can be brought back for 7 days.' },
  { id: 'purge', label: 'Hiding lots of messages', hint: 'The bulk clean-up in Find people.' },
  { id: 'site', label: 'Site switches', hint: 'Resting, staff only, sign-ups and pausing chats.' },
]
const LENGTHS = [{ m: 15, label: '15 minutes' }, { m: 60, label: '1 hour' }, { m: 240, label: '4 hours' }, { m: 1440, label: '1 day' }]
/** Mirrors the server: these hand out roles (so they would outlast the loan) or do nothing on their own. */
const NOT_LENT = new Set(['manage_roles', 'manage_custom_roles', 'assign_custom_roles', 'manage_next_access', 'manage_permissions', 'manage_safety', 'transfer_ownership'])
const LENDABLE = Object.entries(PERMISSION_LABEL).filter(([k]) => !NOT_LENT.has(k)).sort((a, b) => a[1].localeCompare(b[1]))
const powerName = (k: string) => PERMISSION_LABEL[k] ?? k
const left = (until: number) => { const m = Math.max(1, Math.round((until - Date.now()) / 60_000)); return m < 60 ? `${m} min left` : `${Math.round(m / 60)} h left` }
const firstUp = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The owner's own page: what waits for them, their staff, and the switches nobody else has. */
export function PowersPage({ openUser }: { openUser: (id: number) => void }) {
  const d = useLoad(() => ownerApi.get(), [])
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()
  const chats = useAppState().conversations
  const [pick, setPick] = useState('')
  const [rain, setRain] = useState('10')
  useEffect(() => onStaffRequest(d.reload), [d.reload])
  useEffect(() => { if (d.data) setStaffWaiting(d.data.waiting.length) }, [d.data])
  const mine = useMemo(() => Object.values(chats).filter((c) => !d.data?.readOnly.some((r) => r.id === c.id)).map((c) => ({ id: c.id, name: c.name ?? c.members.filter((m) => m.id !== undefined).map((m) => m.displayName).join(', ') })).sort((a, b) => a.name.localeCompare(b.name)), [chats, d.data])
  if (d.error) return <Problem message={d.error} onRetry={d.reload} />
  const data = d.data
  if (!data) return <p className="adm-sub">Loading...</p>
  const everyonePaused = data.staff.length > 0 && data.staff.every((p) => p.frozenAt)
  const rainOk = Number.isInteger(Number(rain)) && Number(rain) >= 1 && Number(rain) <= 1000

  const answer = async (q: StaffRequest, ok: boolean) => {
    const r = await run(async () => { const x = await ownerApi.answer(q.id, ok); if (!x.ok) throw new Error(`It did not go through: ${x.error}`); return x }, ok ? 'Done' : 'Turned down')
    void r; d.reload()
  }
  const pauseAll = async () => {
    if (!everyonePaused && !(await ask({ title: 'Pause every staff member?', body: 'Every admin, mod and trial mod becomes a normal member until you turn them back on. They keep their roles.', confirmLabel: 'Pause everyone', danger: true }))) return
    if ((await run(() => ownerApi.freezeAll(!everyonePaused), everyonePaused ? 'All staff powers are back' : 'All staff paused')) !== undefined) d.reload()
  }
  const setKind = async (k: ApprovalKind, on: boolean) => {
    const kinds = on ? [...data.approval, k] : data.approval.filter((x) => x !== k)
    d.setData({ ...data, approval: kinds })
    if ((await run(() => ownerApi.setApproval(kinds))) === undefined) d.reload()
  }
  const lock = async (id: number, on: boolean) => { if ((await run(() => ownerApi.readOnly(id, on), on ? 'Read-only now' : 'Everyone can write again')) !== undefined) { setPick(''); d.reload() } }

  return (
    <div className="adm-stack" data-testid="admin-powers">
      {node}
      {data.waiting.length > 0 && (
        <Card title="Waiting for you" hint="Saying yes does it as the person who asked, with their powers.">
          <div className="adm-list">
            {data.waiting.map((q) => (
              <div key={q.id} className="adm-item pw-ask" data-testid="power-request">
                <Avatar size="sm" name={q.by.displayName} src={q.by.avatarUrl ?? undefined} color={q.by.avatarColor} />
                <div className="adm-item-main">
                  <strong>{firstUp(q.label)}</strong>
                  <span className="adm-sub">{q.by.displayName} asked {ago(q.createdAt)}{q.reason ? `: "${q.reason}"` : ''}</span>
                </div>
                <div className="adm-row">
                  <Button size="sm" variant="secondary" disabled={busy} data-testid="power-no" onClick={() => void answer(q, false)}>No</Button>
                  <Button size="sm" disabled={busy} data-testid="power-yes" onClick={() => void answer(q, true)}>Yes, do it</Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card title="Your staff" hint="Turn someone's powers off and they are a normal member until you turn them back on."
        actions={data.staff.length > 1 ? <Button size="sm" variant={everyonePaused ? 'primary' : 'secondary'} disabled={busy} data-testid="power-pause-all" onClick={() => void pauseAll()}>{everyonePaused ? 'Turn everyone back on' : 'Pause everyone'}</Button> : undefined}>
        {data.staff.length === 0 ? <p className="adm-sub">No staff yet. Give someone a role from Find people, or lend them a power there.</p> : (
          <div className="adm-list">{data.staff.map((p) => <StaffRow key={p.id} person={p} openUser={openUser} onChanged={d.reload} />)}</div>
        )}
      </Card>

      <Card title="Ask me first" hint="Pick what staff cannot do without your yes. Requests show up here and wait up to 7 days.">
        <div className="adm-list">
          {APPROVAL.map((a) => (
            <label key={a.id} className="adm-item" style={{ cursor: 'pointer' }}>
              <span className="adm-item-main"><strong>{a.label}</strong><span className="adm-sub">{a.hint}</span></span>
              <Switch checked={data.approval.includes(a.id)} disabled={busy} data-testid={`power-ask-${a.id}`} onChange={(on) => void setKind(a.id, on)} aria-label={`Ask me first: ${a.label}`} />
            </label>
          ))}
        </div>
      </Card>

      <div className="adm-grid adm-grid--2">
        <Card title="Read-only chats" hint="Everyone can read and react. Only you and admins can write.">
          <div className="adm-row">
            <select className="adm-select adm-grow" aria-label="Chat to make read-only" value={pick} data-testid="power-lock-pick" onChange={(e) => setPick(e.target.value)}>
              <option value="">Pick a chat</option>
              {mine.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <Button disabled={busy || !pick} data-testid="power-lock" onClick={() => void lock(Number(pick), true)}>Lock</Button>
          </div>
          {data.readOnly.map((c) => (
            <div key={c.id} className="adm-row"><Icon name="lock" size={16} /><span className="adm-grow">{c.name}</span><Button size="sm" variant="secondary" disabled={busy} onClick={() => void lock(c.id, false)}>Unlock</Button></div>
          ))}
          <p className="adm-sub">For a chat you are not in, open it under All chats and use its settings.</p>
        </Card>

        <Card title="No AI check" hint="The AI never looks at what these people send. The word filter and reports still work on them.">
          {(data.aiExempt ?? []).map((p) => (
            <div key={p.id} className="adm-row" data-testid="power-ai-exempt">
              <button type="button" className="pw-who adm-grow" onClick={() => openUser(p.id)}>
                <Avatar size="sm" name={p.displayName} src={p.avatarUrl ?? undefined} color={p.avatarColor} /><span className="adm-item-main"><strong>{p.displayName}</strong><span className="adm-sub">@{p.username}</span></span>
              </button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => ownerApi.aiExempt(p.id, false), `The AI checks ${p.displayName} again`).then((x) => { if (x !== undefined) d.reload() })}>Check again</Button>
            </div>
          ))}
          <p className="adm-sub">{data.aiExempt?.length ? 'To add someone else, open them' : 'Nobody yet, only you. To add someone, open them'} in Find people and turn on "Skip the AI check".</p>
        </Card>

        <Card title="Treat everyone" hint={`${Math.max(0, data.onlineCount - 1)} ${data.onlineCount === 2 ? 'person is' : 'people are'} online besides you.`}>
          <form className="adm-row" style={{ alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); if (rainOk) void run(() => ownerApi.rain(Number(rain))).then((r) => { if (r) setRain('10') }) }}>
            <Input label="Credits each" type="number" min={1} max={1000} value={rain} onChange={(e) => setRain(e.target.value)} />
            <Button type="submit" disabled={busy || !rainOk || data.onlineCount < 2} data-testid="power-rain">Make it rain</Button>
          </form>
          <div className="adm-row" role="group" aria-label="Fill every screen with">
            <span className="adm-sub">Fill every screen with</span>
            {(['confetti', 'hearts', 'snow', 'fireworks'] as const).map((k) => <button key={k} type="button" className="adm-pill" disabled={busy} data-testid={`power-party-${k}`} onClick={() => void run(() => ownerApi.party(k))}>{firstUp(k)}</button>)}
          </div>
        </Card>
      </div>

      {data.decided.length > 0 && (
        <Card title="Answered today">
          <ul className="adm-timeline">
            {data.decided.map((q) => <li key={q.id}><div>{firstUp(q.label)} <Chip tone={q.status === 'approved' ? 'success' : q.status === 'failed' ? 'warn' : 'neutral'}>{q.status === 'approved' ? 'Done' : q.status === 'failed' ? `Did not go through: ${q.result}` : 'Turned down'}</Chip></div><span className="adm-sub">Asked by {q.by.displayName}, {ago(q.createdAt)}</span></li>)}
          </ul>
        </Card>
      )}
    </div>
  )
}

function StaffRow({ person, openUser, onChanged }: { person: PowerPerson; openUser: (id: number) => void; onChanged: () => void }) {
  return (
    <div className="adm-item pw-staff" data-testid="power-staff">
      <button type="button" className="pw-who" onClick={() => openUser(person.id)}>
        <Avatar size="sm" name={person.displayName} src={person.avatarUrl ?? undefined} color={person.avatarColor} />
        <span className="adm-item-main">
          <strong>{person.displayName}</strong>
          <span className="adm-sub">{ROLE_LABEL[person.role ?? 'user']}{person.loans.length ? `, borrowing ${person.loans.map((l) => powerName(l.perm).toLowerCase()).join(', ')}` : ''}</span>
        </span>
      </button>
      <PowerButtons person={person} onChanged={onChanged} />
    </div>
  )
}

/** Pause, lend and undo for one person: a staff row here, and the owner's part of the person drawer. */
export function PowerButtons({ person, onChanged }: { person: { id: number; displayName: string; role?: string; frozenAt?: number | null; loans?: Loan[] }; onChanged: () => void }) {
  const { run, busy } = useRun()
  const [open, setOpen] = useState<null | 'lend' | 'undo'>(null)
  const paused = !!person.frozenAt
  const toggle = async (on: boolean) => {
    if ((await run(() => ownerApi.freeze(person.id, !on), on ? `${person.displayName} has their powers back` : `${person.displayName} is paused`)) !== undefined) onChanged()
  }
  const hasPowers = person.role !== 'user' || !!person.loans?.length || paused
  return (
    <div className="adm-row pw-acts">
      {hasPowers && <Button size="sm" variant="ghost" data-testid="power-undo" onClick={() => setOpen('undo')}>Undo their day</Button>}
      <Button size="sm" variant="ghost" disabled={paused} data-testid="power-lend" onClick={() => setOpen('lend')}>Lend</Button>
      {hasPowers && <span className="pw-switch"><span className="adm-sub">{paused ? 'Paused' : 'On'}</span><Switch checked={!paused} disabled={busy} data-testid="power-pause" onChange={(on) => void toggle(on)} aria-label={`${person.displayName}'s powers`} /></span>}
      {open === 'lend' && <LendDialog person={person} onClose={() => setOpen(null)} onChanged={onChanged} />}
      {open === 'undo' && <UndoDialog person={person} onClose={() => setOpen(null)} />}
    </div>
  )
}

function LendDialog({ person, onClose, onChanged }: { person: { id: number; displayName: string; loans?: Loan[] }; onClose: () => void; onChanged: () => void }) {
  const { run, busy } = useRun()
  const [perm, setPerm] = useState('ban_users')
  const [minutes, setMinutes] = useState(60)
  const [loans, setLoans] = useState(person.loans ?? [])
  const lend = async (p: string, m: number) => {
    const r = await run(() => ownerApi.lend(person.id, p, m), m ? `Lent: ${powerName(p).toLowerCase()}` : 'Taken back')
    if (r) { setLoans(r.loans); onChanged(); if (m) onClose() }
  }
  return (
    <Dialog open onClose={onClose} title={`Lend ${person.displayName} a power`}
      actions={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={busy} data-testid="power-lend-go" onClick={() => void lend(perm, minutes)}>Lend it</Button></>}>
      <div className="adm-stack">
        <label className="adm-stack" style={{ gap: 4 }}><span className="adm-sub">Power</span>
          <select className="adm-select" value={perm} data-testid="power-lend-perm" onChange={(e) => setPerm(e.target.value)}>{LENDABLE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        <div className="adm-stack" style={{ gap: 4 }}><span className="adm-sub">For how long</span>
          <div className="adm-pills" role="group" aria-label="For how long">{LENGTHS.map((x) => <button key={x.m} type="button" className="adm-pill" aria-pressed={minutes === x.m} onClick={() => setMinutes(x.m)}>{x.label}</button>)}</div>
        </div>
        <p className="adm-sub">It ends by itself. They can only use it on people below their own role, and if the power is about people they can open Find people while it lasts.</p>
        {loans.map((l) => <div key={l.perm} className="adm-row"><span className="adm-grow">{powerName(l.perm)} <span className="adm-sub">{left(l.until)}</span></span><Button size="sm" variant="secondary" disabled={busy} onClick={() => void lend(l.perm, 0)}>Take back</Button></div>)}
      </div>
    </Dialog>
  )
}

function UndoDialog({ person, onClose }: { person: { id: number; displayName: string }; onClose: () => void }) {
  const day = useLoad(() => ownerApi.day(person.id), [person.id])
  const { run, busy } = useRun()
  const [off, setOff] = useState<Set<number>>(new Set())
  const [result, setResult] = useState<{ done: number; skipped: { id: number; why: string }[] } | null>(null)
  const list = day.data?.entries ?? []
  const can = list.filter((e) => e.undoable)
  const cannot = list.filter((e) => !e.undoable && !e.undone)
  const ids = can.filter((e) => !off.has(e.id)).map((e) => e.id)
  const go = async () => {
    const r = await run(async () => {
      let done = 0; const skipped: { id: number; why: string }[] = []; let rest = ids
      // The server undoes a few per request; ask again for what is left.
      for (let i = 0; i < 40 && rest.length; i++) {
        const x = await ownerApi.undoDay(person.id, rest)
        done += x.done.length; skipped.push(...x.skipped)
        const seen = new Set([...x.done, ...x.skipped.map((s) => s.id)])
        rest = rest.filter((id) => !seen.has(id))
        if (!x.more) break
      }
      return { done, skipped }
    })
    if (r) { setResult(r); day.reload() }
  }
  const name = (e: DayEntry | undefined) => (e ? actionLine(e.action, e.target, e.details) : 'Something')
  return (
    <Dialog open onClose={onClose} title={`What ${person.displayName} did today`}
      actions={result ? <Button onClick={onClose}>Close</Button> : <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" disabled={busy || !ids.length} loading={busy} data-testid="power-undo-go" onClick={() => void go()}>{ids.length === 1 ? 'Undo 1 thing' : `Undo ${ids.length} things`}</Button></>}>
      {day.error ? <Problem message={day.error} onRetry={day.reload} /> : !day.data ? <p className="adm-sub">Loading...</p> : result ? (
        <div className="adm-stack" data-testid="power-undo-result">
          <strong>{result.done === 1 ? '1 thing is' : `${result.done} things are`} back how {result.done === 1 ? 'it was' : 'they were'}.</strong>
          {result.skipped.length > 0 && <ul className="adm-timeline">{result.skipped.map((s) => <li key={s.id}><div>{name(list.find((e) => e.id === s.id))}</div><span className="adm-sub">Left alone: {s.why.toLowerCase()}</span></li>)}</ul>}
        </div>
      ) : (
        <div className="adm-stack">
          {!list.length && <p className="adm-sub">No staff actions in the last 24 hours.</p>}
          {can.length > 0 && <div className="pw-day">{can.map((e) => (
            <label key={e.id} className="adm-row"><input type="checkbox" className="adm-check" checked={!off.has(e.id)} onChange={() => setOff((s) => { const n = new Set(s); if (!n.delete(e.id)) n.add(e.id); return n })} /><span className="adm-grow">{name(e)} <span className="adm-sub">{ago(e.createdAt)}</span></span></label>
          ))}</div>}
          {cannot.length > 0 && <details><summary className="adm-sub">{cannot.length} that cannot be undone</summary><ul className="adm-timeline">{cannot.map((e) => <li key={e.id}><div>{name(e)}</div><span className="adm-sub">{ago(e.createdAt)}</span></li>)}</ul></details>}
        </div>
      )}
    </Dialog>
  )
}
