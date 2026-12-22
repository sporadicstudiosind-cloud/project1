import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { copyText } from '../../components/admin/feat/clipboard'
import { openPanel } from '../../components/panel/panelState'
import { UserResults } from '../../components/UserResults'
import { useUserSearch } from '../../hooks'
import { fetchCrew, groupLink, setGroupLink, type Crew } from '../../groupInvite'
import type { Conversation } from '../../types'
import { confirmDialog, toast } from '../../ui'
import { Button, Icon } from '../../ds'
import './invite.css'

const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
const fail = (e: unknown) => toast.error(errorMessage(e))

async function send(conv: Conversation, link: string) {
  if (canShare) {
    try { await navigator.share({ title: conv.name ?? 'SillyChat', text: `Join "${conv.name}" on SillyChat!`, url: link }); return } catch (e) { if ((e as Error).name === 'AbortError') return }
  }
  if (await copyText(link)) toast.success('Group link copied. Send it to your friends!')
  else toast.error('Could not copy. Open the chat info to see the link.')
}

function useCrew(convId: number) {
  const [crew, setCrew] = useState<Crew | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => { setError(null); return fetchCrew(convId).then(setCrew, (e) => setError(errorMessage(e))) }, [convId])
  useEffect(() => { setCrew(null); void load() }, [load])
  return { crew, setCrew, error, load }
}

/** One tap: turns the link on if needed, then shares or copies it. */
function InviteButton({ conv, crew, onCode, size }: { conv: Conversation; crew: Crew; onCode: (code: string | null) => void; size?: 'sm' }) {
  const [busy, setBusy] = useState(false)
  if (!crew.code && !crew.canManage) return null
  const go = async () => {
    setBusy(true)
    try {
      const code = crew.code ?? (await setGroupLink(conv.id, 'on'))
      if (code) { onCode(code); await send(conv, groupLink(code, crew.ref)) }
    } catch (e) { fail(e) } finally { setBusy(false) }
  }
  return <Button size={size} loading={busy} data-testid="group-invite" onClick={() => void go()}>{crew.code ? (canShare ? 'Share group link' : 'Copy group link') : 'Invite with a link'}</Button>
}

/** Empty group: the first thing to do is get people in. */
export function EmptyGroupInvite({ conv }: { conv: Conversation }) {
  const { crew, setCrew } = useCrew(conv.id)
  return crew && <InviteButton conv={conv} crew={crew} onCode={(code) => setCrew({ ...crew, code })} />
}

// "Add people" in the top bar opens the chat info at the picker, whether or not the panel is already open.
const ADD_EVENT = 'sillychat:add-people'
let wantAdd = false
export function openAddPeople() { wantAdd = true; openPanel('info'); window.dispatchEvent(new Event(ADD_EVENT)) }

/** Chat info, top of a group: search someone and tap to add them (owner and admins). Everyone else has the link below. */
export function AddPeople({ conv }: { conv: Conversation }) {
  const search = useUserSearch()
  const box = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)
  const can = conv.myRole === 'owner' || conv.myRole === 'admin'
  const memberIds = useMemo(() => conv.members.map((m) => m.id), [conv.members])
  useEffect(() => {
    const go = () => {
      if (!wantAdd) return
      wantAdd = false
      box.current?.scrollIntoView({ block: 'start' })
      box.current?.querySelector('input')?.focus()
    }
    const t = window.setTimeout(go, 60) // after the sheet has taken focus
    window.addEventListener(ADD_EVENT, go)
    return () => { window.clearTimeout(t); window.removeEventListener(ADD_EVENT, go) }
  }, [])
  const add = async (id: number, name: string) => {
    if (busy) return
    setBusy(true)
    try { actions.upsertConversation((await api.addMembers(conv.id, [id])).conversation); search.setQuery(''); toast.success(`${name} is in the group`) } catch (e) { fail(e) } finally { setBusy(false) }
  }
  return (
    <section className="nx-crew-add" ref={box}>
      <h3>Add people</h3>
      {can ? <>
        <input className="input" type="search" data-testid="crew-add-search" placeholder="Search by name" aria-label="Search people to add" value={search.query} onChange={(e) => search.setQuery(e.target.value)} />
        {search.query.trim() && <UserResults query={search.query} results={search.results} loading={search.loading} excludeIds={memberIds} onPick={(u) => void add(u.id, u.displayName)} />}
      </> : <p className="nx-muted-text">Only the owner and admins can add people directly. You can still share the group link below if it is on.</p>}
    </section>
  )
}

/** Chat info: the group's link and its weekly goals. */
export function GroupCrew({ conv }: { conv: Conversation }) {
  const { crew, setCrew, error, load } = useCrew(conv.id)
  const [busy, setBusy] = useState(false)
  if (error) return <p role="alert">{error} <Button size="sm" variant="ghost" onClick={() => void load()}>Try again</Button></p>
  if (!crew) return <p className="nx-muted-text" role="status">Loading…</p>
  const change = async (action: 'new' | 'off') => {
    if (!(await confirmDialog(action === 'off'
      ? { title: 'Turn off the group link?', body: 'The current link stops working. People already in the group stay.', confirmLabel: 'Turn off' }
      : { title: 'Make a new link?', body: 'The current link stops working, so anyone you already sent it to needs the new one.', confirmLabel: 'Make new link' }))) return
    setBusy(true)
    try { setCrew({ ...crew, code: await setGroupLink(conv.id, action) }); toast.success(action === 'off' ? 'Group link is off' : 'New group link is ready') } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const next = crew.goals.find((g) => !g.reached)
  return (
    <div className="nx-crew" data-testid="group-crew">
      <section>
        <h3>Invite with a link</h3>
        <p className="nx-muted-text">{crew.code ? 'Anyone with this link can join, even without an account yet. You get the usual invite credits for new people.'
          : crew.canManage ? 'Make a link anyone can join with, even without an account yet.' : 'The group link is off. The owner or an admin can turn it on.'}</p>
        {crew.code && <input className="nx-inv-link" readOnly value={groupLink(crew.code, crew.ref)} aria-label="Group link" data-testid="group-link" onFocus={(e) => e.currentTarget.select()} />}
        <div className="nx-crew-actions">
          <InviteButton conv={conv} crew={crew} size="sm" onCode={(code) => setCrew({ ...crew, code })} />
          {crew.code && crew.canManage && <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void change('new')}>New link</Button>
            <Button size="sm" variant="secondary" disabled={busy} data-testid="group-link-off" onClick={() => void change('off')}>Turn off</Button>
          </>}
        </div>
      </section>
      <section>
        <h3>Group goals</h3>
        <p className="nx-muted-text">{next ? <><b>{Math.min(crew.active, next.people)} of {next.people}</b> people active this week. </> : 'Every goal reached! '}Active means {crew.needed} or more messages in 7 days. Everyone in the group gets the reward, and none of these can be bought.</p>
        <ul className="nx-inv-goals" data-testid="group-goals">
          {crew.goals.map((g) => (
            <li key={g.people} data-done={g.reached ? '' : undefined}>
              <span className="nx-crew-n" aria-hidden="true">{g.people}</span>
              <span className="nx-inv-who"><strong>{g.reward}</strong><span>{g.people} active people</span>
                {g === next && <progress max={g.people} value={Math.min(crew.active, g.people)} aria-label={`${crew.active} of ${g.people} active people`} />}</span>
              {g.reached && <span className="nx-inv-plus"><Icon name="check" size={18} aria-label="Reached" aria-hidden={false} /></span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
