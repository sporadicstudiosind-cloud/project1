import { useEffect, useState, type FormEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { copyText } from '../../components/admin/feat/clipboard'
import { fetchCrew, groupLink, setGroupLink } from '../../groupInvite'
import { useAppState } from '../../hooks'
import { toast } from '../../ui'
import { Avatar, Button, Input, Sheet } from '../../ds'
import { Qr } from './InviteSheet'
import './invite.css'

const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
const SEATS = 5
/** Any part of the app can open this: optionally for a group that already exists. */
const EVENT = 'sillychat:bring-group'
export const openBringGroup = (convId?: number) => window.dispatchEvent(new CustomEvent(EVENT, { detail: convId }))

/** Move a whole friend group over in one go: name it, get one link, drop it in the old chat, watch people arrive. */
export function BringGroup() {
  const [open, setOpen] = useState(false)
  const [id, setId] = useState<number | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const conv = useAppState().conversations[id ?? -1]

  const ready = async (convId: number) => {
    const crew = await fetchCrew(convId)
    const code = crew.code ?? (await setGroupLink(convId, 'on'))
    if (code) setLink(groupLink(code, crew.ref))
  }
  useEffect(() => {
    const on = (e: Event) => {
      const convId = (e as CustomEvent<number | undefined>).detail ?? null
      setOpen(true); setError(null); setName(''); setLink(null); setId(convId)
      if (convId) ready(convId).catch((err) => setError(errorMessage(err)))
    }
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true); setError(null)
    try {
      const { conversation } = await api.createGroup(name.trim(), [])
      actions.upsertConversation(conversation)
      setId(conversation.id)
      await ready(conversation.id)
    } catch (err) { setError(errorMessage(err)) } finally { setBusy(false) }
  }
  const close = () => setOpen(false)
  const message = `I made us a group chat: ${conv?.name ?? ''}\nIt opens in your browser, no app needed:\n${link ?? ''}`
  const share = async () => {
    if (canShare) { try { await navigator.share({ text: message }); return } catch (e) { if ((e as Error).name === 'AbortError') return } }
    if (await copyText(message)) toast.success('Copied. Paste it in your old group chat!')
    else toast.error('Could not copy. Press and hold the link instead.')
  }
  const people = conv?.members ?? []

  return (
    <Sheet open={open} onClose={close} title={conv ? `Bring people to ${conv.name}` : 'Bring your friend group'}>
      <div className="nx-sheet-body nx-inv" data-testid="bring-group">
        {error && <p role="alert">{error}</p>}
        {!conv ? (
          <form className="nx-inv-hero" onSubmit={(e) => void create(e)}>
            <p>Name your group and you get one link. Paste it in the chat you already have, and everyone who taps it lands straight in the group.</p>
            <Input label="Group name" data-testid="bring-name" maxLength={60} autoFocus placeholder="e.g. Lunch table" value={name} onChange={(e) => setName(e.target.value)} />
            <div><Button type="submit" data-testid="bring-create" loading={busy} disabled={!name.trim()}>Make the group</Button></div>
          </form>
        ) : !link ? (!error && <p className="nx-muted-text" role="status">Getting your link…</p>) : (
          <>
            <section className="nx-inv-hero">
              <h3>1. Send this to your friends</h3>
              <pre className="nx-bring-msg" data-testid="bring-message">{message}</pre>
              <div className="nx-inv-actions"><Button data-testid="bring-share" onClick={() => void share()}>{canShare ? 'Share message' : 'Copy message'}</Button></div>
            </section>
            <section>
              <h3>2. Watch them arrive</h3>
              <ul className="nx-bring-seats" aria-label={`${people.length} in the group`}>
                {people.slice(0, 12).map((m) => <li key={m.id}><Avatar name={m.displayName} src={m.avatarUrl ?? undefined} color={m.avatarColor} size="lg" /><span>{m.displayName}</span></li>)}
                {Array.from({ length: Math.max(0, SEATS - people.length) }, (_, i) => <li key={`e${i}`} aria-hidden="true"><span className="nx-bring-empty" /><span>Free</span></li>)}
              </ul>
              <p className="nx-muted-text">Together in person? They can scan this instead.</p>
              <Qr text={link} />
            </section>
            <div className="nx-inv-actions"><Button variant="secondary" data-testid="bring-open" onClick={() => { close(); void actions.openConversation(conv.id) }}>Open the group</Button></div>
          </>
        )}
      </div>
    </Sheet>
  )
}
