import { useState } from 'react'
import type { Me } from '../../../types'
import { Avatar, Button, Dialog, Input } from '../../../ds'
import { deletedApi, type DeletedAccount } from '../api'
import { Chip, Problem, ago, fmtTime, useConfirm, useLoad, useRun } from '../kit'

const daysLeft = (at: number) => { const d = Math.ceil((at - Date.now()) / 86_400_000); return d <= 0 ? 'Being erased now' : d === 1 ? 'Last day' : `${d} days left` }

/** Deleted accounts wait here for a week: bring them back, or erase them early. */
export function DeletedPage({ me }: { me: Me }) {
  const d = useLoad(() => deletedApi.list(), [])
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()
  const [erase, setErase] = useState<DeletedAccount | null>(null)
  const [typed, setTyped] = useState('')
  if (d.error) return <Problem message={d.error} onRetry={d.reload} />
  if (d.missing) return <p className="adm-sub">Deleted accounts are erased right away on this server.</p>
  if (!d.data) return <p className="adm-sub">Loading...</p>
  const restore = async (a: DeletedAccount) => {
    const ok = await ask({
      title: `Bring back @${a.user.username}?`, confirmLabel: 'Bring back',
      body: a.self ? 'They deleted this account themselves. Only bring it back if they asked you to. Their messages, chats and credits return, and they can sign in again.' : 'Their messages, chats and credits return, and they can sign in again.',
    })
    if (ok && (await run(() => deletedApi.restore(a.user.id), `@${a.user.username} is back`)) !== undefined) d.reload()
  }
  const eraseNow = async () => {
    if (!erase) return
    if ((await run(() => deletedApi.erase(erase.user.id, typed), 'Erased for good')) !== undefined) { setErase(null); d.reload() }
  }
  const match = !!erase && typed.trim().replace(/^@/, '').toLowerCase() === erase.user.username.toLowerCase()
  return (
    <div className="adm-card" data-testid="admin-deleted">
      {node}
      {d.data.accounts.length === 0 ? (
        <div className="adm-empty"><strong>Nobody here</strong><span>Deleted accounts wait here for 7 days before they are erased.</span></div>
      ) : (
        <div className="adm-list">
          {d.data.accounts.map((a) => (
            <div key={a.user.id} className="adm-item pw-ask" data-testid={`deleted-${a.user.id}`}>
              <Avatar size="sm" name={a.user.displayName} src={a.user.avatarUrl ?? undefined} color={a.user.avatarColor} />
              <div className="adm-item-main">
                <strong>{a.user.displayName} <span className="adm-sub">@{a.user.username}</span></strong>
                <span className="adm-sub" title={fmtTime(a.deletedAt)}>{a.self ? 'Deleted by themselves' : `Deleted by ${a.by ?? 'staff'}`} {ago(a.deletedAt)}{a.reason ? `: "${a.reason}"` : ''}</span>
              </div>
              <div className="adm-row">
                {a.banned && <Chip tone="danger">Banned</Chip>}
                <span title={`Erased ${fmtTime(a.purgeAt)}`}><Chip tone={a.purgeAt - Date.now() < 86_400_000 ? 'warn' : 'neutral'}>{daysLeft(a.purgeAt)}</Chip></span>
                {a.canAct ? (<>
                  {a.canErase && <Button size="sm" variant="ghost" disabled={busy} data-testid={`deleted-erase-${a.user.id}`} onClick={() => { setTyped(''); setErase(a) }}>Erase now</Button>}
                  <Button size="sm" variant="secondary" disabled={busy} data-testid={`deleted-restore-${a.user.id}`} onClick={() => void restore(a)}>Bring back</Button>
                </>) : <span className="adm-sub">{me.role === 'owner' ? '' : 'Ask the owner'}</span>}
              </div>
            </div>
          ))}
        </div>
      )}
      <Dialog open={!!erase} onClose={() => setErase(null)} title={`Erase @${erase?.user.username} now?`}
        actions={<><Button variant="secondary" onClick={() => setErase(null)}>Cancel</Button><Button variant="danger" disabled={busy || !match} data-testid="deleted-erase-confirm" onClick={() => void eraseNow()}>Erase for good</Button></>}>
        <p className="adm-dialog-body">Their profile, messages and files are gone for good. Nobody can bring them back after this.</p>
        <Input label={`Type @${erase?.user.username} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Dialog>
    </div>
  )
}
