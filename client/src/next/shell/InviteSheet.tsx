import { useEffect, useMemo, useState } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { copyText } from '../../components/admin/feat/clipboard'
import { Avatar, Button, Icon, Sheet, Tabs } from '../../ds'
import { currentSubscription, enablePush, fetchPushKey, pushSupport } from '../../push'
import { getNotifSettings } from '../../notifications/settings'
import { openSettings } from '../../components/settings/SettingsLauncher'
import { inviteLink, loadReferrals, resetReferrals, useReferrals, wearColor, wearEffect, type EffectId, type CreditsTab } from '../../invite'
import { socket } from '../../socket'
import type { Me, PublicUser } from '../../types'
import { confirmDialog, toast } from '../../ui'
import { nameColorProps } from '../../components/roles/CustomRoleBadges'
import { ShopThemes } from './ShopThemes'
import './invite.css'

const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
export const EFFECT_NAMES: Record<EffectId, string> = { glow: 'Glow', pulse: 'Pulse', ice: 'Ice', fire: 'Fire', rainbow: 'Rainbow', gold: 'Gold', ocean: 'Ocean', toxic: 'Toxic', neon: 'Neon', galaxy: 'Galaxy' }

async function copyLink(code: string) {
  if (await copyText(inviteLink(code))) toast.success('Invite link copied')
  else toast.error('Could not copy. Press and hold the link instead.')
}
async function shareLink(code: string) {
  try { await navigator.share({ title: 'SillyChat', text: 'Join me on SillyChat!', url: inviteLink(code) }) } catch (e) {
    if ((e as Error).name !== 'AbortError') await copyLink(code)
  }
}
async function sayHi(user: PublicUser) {
  try {
    const { conversation } = await api.createDm(user.id)
    actions.upsertConversation(conversation)
    await actions.openConversation(conversation.id)
  } catch (e) { toast.error(errorMessage(e)) }
}

/** QR of the link. The encoder is loaded only when this is shown. Always dark on white so cameras can read it. */
function Qr({ text }: { text: string }) {
  const [svg, setSvg] = useState<{ d: string; n: number } | null>(null)
  useEffect(() => {
    let on = true
    void import('qrcode-generator').then(({ default: qrcode }) => {
      const q = qrcode(0, 'M'); q.addData(text); q.make()
      const n = q.getModuleCount(); let d = ''
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`
      if (on) setSvg({ d, n })
    }).catch(() => undefined)
    return () => { on = false }
  }, [text])
  return (
    <div className="nx-inv-qr" data-testid="invite-qr">
      {svg && <svg viewBox={`-2 -2 ${svg.n + 4} ${svg.n + 4}`} role="img" aria-label="QR code for your invite link" shapeRendering="crispEdges"><path d={svg.d} fill="#15101f" /></svg>}
    </div>
  )
}

const PUSH_HIDE_KEY = 'sc-push-card-hidden'
/** Home: one tap to get notified while SillyChat is closed. Only shown while it is possible and still off. */
function PushCard({ onGone }: { onGone: () => void }) {
  const [busy, setBusy] = useState(false)
  const install = pushSupport() === 'needs-install'
  const on = async () => {
    setBusy(true)
    try { await enablePush(getNotifSettings().previews); toast.success('Notifications are on for this device'); onGone() } catch (e) { toast.error(errorMessage(e)); setBusy(false) }
  }
  const hide = () => { try { localStorage.setItem(PUSH_HIDE_KEY, '1') } catch { /* blocked */ } onGone() }
  return (
    <section className="nx-inv-card" data-testid="push-card">
      <Icon name="bell" size={22} />
      <div className="nx-inv-card-text"><strong>Know when someone messages you</strong><span>{install ? 'Add SillyChat to your Home Screen, open it there, then turn on notifications.' : 'Get notified on this device even when SillyChat is closed.'}</span></div>
      {!install && <Button size="sm" loading={busy} data-testid="push-card-on" onClick={() => void on()}>Turn on</Button>}
      <button type="button" className="nx-inv-x" aria-label="Hide this card" onClick={hide}><Icon name="close" size={16} /></button>
    </section>
  )
}
async function pushCardWanted(): Promise<boolean> {
  try { if (localStorage.getItem(PUSH_HIDE_KEY) === '1') return false } catch { /* blocked */ }
  const support = pushSupport()
  if (support === 'needs-install') return true
  if (support !== 'ok' || Notification.permission === 'denied' || (await currentSubscription())) return false
  return (await fetchPushKey()).enabled
}

const HIDE_KEY = 'sc-invite-card-hidden'
/** Home: share your link in one tap, or say hi to whoever invited you. */
export function InviteCard({ onOpen }: { onOpen: () => void }) {
  const r = useReferrals()
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY) === '1' } catch { return false } })
  const [push, setPush] = useState(false)
  useEffect(() => { void loadReferrals().catch(() => undefined); pushCardWanted().then(setPush, () => undefined) }, [])
  if (!r) return null
  const hide = () => { setHidden(true); try { localStorage.setItem(HIDE_KEY, '1') } catch { /* blocked */ } }
  const by = r.invitedBy
  const earned = r.friends.some((f) => f.status === 'rewarded')
  // One card at a time: whoever invited you, then notifications, then invites.
  if (!(by && !earned && r.earned < r.rewards.invitee) && push) return <PushCard onGone={() => setPush(false)} />
  return (
    <>
      {by && !earned && r.earned < r.rewards.invitee && (
        <section className="nx-inv-card" data-testid="invited-by">
          <Avatar name={by.displayName} src={by.avatarUrl ?? undefined} color={by.avatarColor} />
          <div className="nx-inv-card-text"><strong>{by.displayName} invited you</strong><span>Send {r.rewards.messages} messages and you get {r.rewards.invitee} credits.</span></div>
          <Button size="sm" data-testid="invited-by-hi" onClick={() => void sayHi(by)}>Say hi</Button>
        </section>
      )}
      {!hidden && !(by && !earned && r.earned < r.rewards.invitee) && (
        <section className="nx-inv-card" data-testid="invite-card">
          <button type="button" className="nx-inv-card-text nx-inv-card-open" onClick={onOpen}>
            <strong>Bring your friends</strong>
            <span>{r.credits > 0 ? <><b>{r.credits} credits</b> to spend. </> : null}Get {r.rewards.inviter} for each friend who joins and chats.</span>
          </button>
          <Button size="sm" data-testid="invite-card-share" onClick={() => void (canShare ? shareLink(r.code) : copyLink(r.code))}>{canShare ? 'Share link' : 'Copy link'}</Button>
          <button type="button" className="nx-inv-x" aria-label="Hide this card" onClick={hide}><Icon name="close" size={16} /></button>
        </section>
      )}
    </>
  )
}

const STATUS = { pending: 'Joined, not chatting yet', rewarded: 'Active', same_device: 'Same device, no credits' } as const

export function InviteSheet({ me, open, startTab = 'invite', onClose }: { me: Me; open: boolean; startTab?: CreditsTab; onClose: () => void }) {
  const r = useReferrals()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [qr, setQr] = useState(false)
  const [tab, setTab] = useState<string>(startTab)

  useEffect(() => { resetReferrals() }, [me.id])
  useEffect(() => { if (open) setTab(startTab) }, [open, startTab])
  useEffect(() => { if (open) { setError(null); loadReferrals().catch((e) => setError(errorMessage(e))) } }, [open])
  // A friend joined or became active: say so, and refresh.
  useEffect(() => {
    const on = (e: { kind: 'joined' | 'reward' | 'grant'; name: string; credits?: number }) => {
      toast.success(e.kind === 'grant' ? `You got ${e.credits} credits from the owner` : e.kind === 'reward' ? `+${e.credits} credits: ${e.name} is chatting now` : `${e.name} joined from your invite`)
      void loadReferrals().catch(() => undefined)
    }
    socket.on('referral:update', on)
    return () => { socket.off('referral:update', on) }
  }, [])
  const link = useMemo(() => (r ? inviteLink(r.code) : ''), [r?.code]) // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (id: EffectId | null) => {
    const e = r?.effects.find((x) => x.id === id)
    const buy = !!e && !e.owned
    if (buy && !(await confirmDialog({ title: `Get ${EFFECT_NAMES[e.id]} for ${e.price} credits?`, body: 'It is yours to keep, and everyone sees it around your picture.', confirmLabel: 'Get it' }))) return
    setBusy(true)
    try { actions.applyUser(await wearEffect(id, buy)) } catch (err) { toast.error(errorMessage(err)) } finally { setBusy(false) }
  }

  const pickColor = async (id: string | null) => {
    const x = r?.colors.find((y) => y.id === id)
    const buy = !!x && !x.owned
    if (buy && !(await confirmDialog({ title: `Get this name colour for ${x.price} credits?`, body: 'Your name shows in this colour in every chat. It is yours to keep.', confirmLabel: 'Get it' }))) return
    setBusy(true)
    try { actions.applyUser(await wearColor(id, buy)) } catch (err) { toast.error(errorMessage(err)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Credits" width={820} sizeKey="credits">
      <div className="nx-sheet-body nx-inv" data-testid="invite-sheet">
        {error && <p role="alert">{error} <Button size="sm" variant="ghost" onClick={() => { setError(null); loadReferrals().catch((e) => setError(errorMessage(e))) }}>Try again</Button></p>}
        {!r && !error && <p className="nx-muted-text" role="status">Loading…</p>}
        {r && (
          <>
            <div className="nx-inv-balance"><strong data-testid="invite-credits">{r.credits}</strong><span>credits to spend<br />{r.earned} earned in total</span></div>
            <Tabs aria-label="Credits" value={tab} onChange={setTab} tabs={[{ id: 'invite', label: 'Invite' }, { id: 'shop', label: 'Shop' }, { id: 'goals', label: 'Goals' }, { id: 'top', label: 'Ranks' }]} />
            {tab === 'invite' && (<>
            <section className="nx-inv-hero">
              <p>You get <b>{r.rewards.inviter} credits</b> and your friend gets <b>{r.rewards.invitee}</b> once they've sent {r.rewards.messages} messages.</p>
              <input className="nx-inv-link" readOnly value={link} aria-label="Your invite link" data-testid="invite-link" onFocus={(e) => e.currentTarget.select()} />
              <div className="nx-inv-actions">
                <Button data-testid="invite-copy" onClick={() => void copyLink(r.code)}>Copy link</Button>
                {canShare && <Button variant="secondary" data-testid="invite-share" onClick={() => void shareLink(r.code)}>Share</Button>}
                <Button variant="secondary" data-testid="invite-qr-toggle" aria-expanded={qr} onClick={() => setQr((v) => !v)}>{qr ? 'Hide QR' : 'QR code'}</Button>
              </div>
              {qr && <Qr text={link} />}
            </section>

            <section>
              <h3>Your friends</h3>
              {r.friends.length === 0 ? <p className="nx-muted-text">Nobody yet. Friends who join from your link show up here.</p> : (
                <ul className="nx-inv-list">
                  {r.friends.map((f) => (
                    <li key={f.user.id}>
                      <Avatar size="sm" name={f.user.displayName} src={f.user.avatarUrl ?? undefined} color={f.user.avatarColor} effect={f.user.pfpEffect ?? undefined} />
                      <span className="nx-inv-who"><strong>{f.user.displayName}</strong><span>{STATUS[f.status]}</span></span>
                      {f.status === 'rewarded' ? <span className="nx-inv-plus">+{r.rewards.inviter}</span>
                        : <Button size="sm" variant="ghost" onClick={() => { onClose(); void sayHi(f.user) }}>Say hi</Button>}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            </>)}
            {tab === 'shop' && (<>
            <section>
              <h3>Picture effects</h3>
              <div className="nx-inv-fx">
                <button type="button" className="nx-inv-fx-opt" aria-pressed={!r.effect} disabled={busy} data-testid="effect-none" onClick={() => void pick(null)}>
                  <Avatar size="lg" name={me.displayName} src={me.avatarUrl ?? undefined} color={me.avatarColor} /><strong>None</strong><span>Free</span>
                </button>
                {r.effects.map((e) => (
                  <button key={e.id} type="button" className="nx-inv-fx-opt" aria-pressed={r.effect === e.id} disabled={busy || (!e.owned && r.credits < e.price)} data-testid={`effect-${e.id}`} onClick={() => void pick(e.id)}>
                    <Avatar size="lg" name={me.displayName} src={me.avatarUrl ?? undefined} color={me.avatarColor} effect={e.id} />
                    <strong>{EFFECT_NAMES[e.id]}</strong><span>{r.effect === e.id ? 'Wearing' : e.owned ? 'Owned' : `${e.price} credits`}</span>
                  </button>
                ))}
              </div>
            </section>

            <section>
              <h3>Name colours</h3>
              <div className="nx-inv-colors">
                <button type="button" aria-pressed={!r.color} disabled={busy} data-testid="color-none" onClick={() => void pickColor(null)}><strong>{me.displayName}</strong><span>Default, free</span></button>
                {r.colors.map((x) => (
                  <button key={x.id} type="button" aria-pressed={r.color === x.hex} disabled={busy || (!x.owned && r.credits < x.price)} data-testid={`color-${x.id}`} aria-label={`${x.id}, ${x.owned ? 'owned' : `${x.price} credits`}`} onClick={() => void pickColor(x.id)}>
                    <strong {...nameColorProps({ nameColor: x.hex })}>{me.displayName}</strong><span>{r.color === x.hex ? 'Wearing' : x.owned ? 'Owned' : `${x.price} credits`}</span>
                  </button>
                ))}
              </div>
            </section>

            <section>
              <h3>Themes</h3>
              <ShopThemes credits={r.credits} />
              <Button variant="secondary" data-testid="credits-themes" onClick={() => { onClose(); openSettings('appearance') }}>Wear or preview themes</Button>
            </section>
            </>)}
            {tab === 'goals' && (
              <ul className="nx-inv-goals" data-testid="credits-goals">
                {[...r.achievements].sort((a, b) => Number(a.done) - Number(b.done) || b.progress / b.count - a.progress / a.count).map((a) => (
                  <li key={a.id} data-done={a.done ? '' : undefined}>
                    <span className="nx-inv-emoji" aria-hidden="true">{a.emoji}</span>
                    <span className="nx-inv-who">
                      <strong>{a.title}</strong><span>{a.label}</span>
                      {!a.done && <progress max={a.count} value={a.progress} aria-label={`${a.title}: ${a.progress} of ${a.count}`} />}
                    </span>
                    <span className="nx-inv-plus">{a.done ? <Icon name="check" size={18} aria-label="Done" aria-hidden={false} /> : a.reward ? `+${a.reward}` : null}</span>
                  </li>
                ))}
              </ul>
            )}
            {tab === 'top' && (
              <section>
                <p className="nx-muted-text">Most credits earned in total. Spending does not lower your rank.</p>
                <ol className="nx-inv-list" data-testid="credits-top">
                  {r.top.map((t, i) => (
                    <li key={t.user.id} data-me={t.user.id === me.id ? '' : undefined}>
                      <span className="nx-inv-rank">{i + 1}</span>
                      <Avatar size="sm" name={t.user.displayName} src={t.user.avatarUrl ?? undefined} color={t.user.avatarColor} effect={t.user.pfpEffect ?? undefined} />
                      <span className="nx-inv-who"><strong>{t.user.id === me.id ? 'You' : t.user.displayName}</strong></span>
                      <span className="nx-inv-plus">{t.earned}</span>
                    </li>
                  ))}
                </ol>
                {r.top.length === 0 && <p>No one has earned credits yet. First place is open.</p>}
              </section>
            )}
          </>
        )}
      </div>
    </Sheet>
  )
}
