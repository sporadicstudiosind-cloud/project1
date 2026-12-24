import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { actions } from '../../actions'
import { errorMessage } from '../../api'
import { nameColorProps } from '../../components/roles/CustomRoleBadges'
import { openSettings } from '../../components/settings/openSettings'
import { useAppState } from '../../hooks'
import { buyTheme, EFFECT_NAMES, sendGift, takeGiftTarget, wearColor, wearEffect, wearItem, type GiftKind, type ItemKind, type Referrals } from '../../invite'
import { getNotifSettings, setNotifSettings } from '../../notifications/settings'
import { playTone, type SoundTone } from '../../notifications/sound'
import { useResolvedTheme } from '../../theme'
import type { Me } from '../../types'
import { confirmDialog, toast } from '../../ui'
import { Avatar, Button, Icon, Tabs } from '../../ds'
import { SendFx } from '../chat/SendFx'
import { loadThemeState, useThemeState } from '../themes/state'
import { themeDef } from '../themes/data'
import { previewTokens } from '../themes/tokens'

interface Entry { kind: GiftKind; id: string; name: string; what: string; price: number; owned: boolean; worn: boolean; pic: ReactNode; goal?: number; set?: string; tier?: number }
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

function FxDemo({ fx }: { fx: string }) {
  const [n, setN] = useState(0)
  return <span className="nx-fx-demo" data-play={n ? fx : undefined} key={n} onPointerEnter={() => setN((v) => v + 1)}><b>Hey!</b>{n > 0 && <SendFx fx={fx} />}</span>
}

/** Everything credits buy, for me or as a gift to someone I have a direct chat with. */
export function ShopTab({ me, r, onClose }: { me: Me; r: Referrals; onClose: () => void }) {
  const { conversations, blockedIds } = useAppState()
  const scheme = useResolvedTheme()
  const { state } = useThemeState()
  const [busy, setBusy] = useState(false)
  const [target] = useState(takeGiftTarget)
  const [mode, setMode] = useState<string>(target ? 'gift' : 'me')
  const [toId, setToId] = useState<number | null>(target)
  const [tone, setTone] = useState<string>(() => getNotifSettings().tone)
  useEffect(() => { if (!r.items.some((i) => i.kind === 'sound')) return; setTone(getNotifSettings().tone) }, [r])

  const friends = useMemo(() => Object.values(conversations).filter((c) => c.type === 'dm' && !c.isGlobal)
    .map((c) => ({ conv: c, user: c.members.find((m) => m.id !== me.id) })).filter((x) => x.user && !blockedIds.includes(x.user.id))
    .sort((a, b) => b.conv.updatedAt - a.conv.updatedAt), [conversations, blockedIds, me.id])
  const gift = mode === 'gift'
  const friend = gift ? friends.find((f) => f.user!.id === toId) : undefined
  const who = friend?.user ?? me

  const act = async (e: Entry) => {
    if (busy) return
    if (e.kind === 'sound') playTone(e.id as SoundTone, getNotifSettings().volume || 0.6)
    if (gift) {
      if (!friend) return
      const name = friend.user!.displayName
      if (!(await confirmDialog({ title: `Give ${name} ${e.name} for ${e.price} credits?`, body: `${e.what}. They keep it, and the chat shows it came from you.`, confirmLabel: 'Send gift' }))) return
      setBusy(true)
      try { await sendGift(friend.conv.id, e.kind, e.id); toast.success(`${name} got your gift`) } catch (err) { toast.error(errorMessage(err)) } finally { setBusy(false) }
      return
    }
    if (!e.owned && !(await confirmDialog({ title: `Get ${e.name} for ${e.price.toLocaleString()} credits?`, body: `${e.what}. It is yours to keep.`, confirmLabel: 'Get it' }))) return
    const buy = !e.owned
    const off = e.worn // tapping what you wear takes it off
    setBusy(true)
    try {
      if (e.kind === 'effect') actions.applyUser(await wearEffect(off ? null : (e.id as never), buy))
      else if (e.kind === 'color') actions.applyUser(await wearColor(off ? null : e.id, buy))
      else if (e.kind === 'theme') { await buyTheme(e.id); await loadThemeState(true); toast.success(`${e.name} is yours`) }
      else if (e.kind === 'sound') {
        if (buy) await wearItem('sound', e.id, true)
        const next = (off ? 'pop' : e.id) as SoundTone
        setNotifSettings({ tone: next }); setTone(next)
      } else actions.applyUser(await wearItem(e.kind as ItemKind, off ? null : e.id, buy))
    } catch (err) { toast.error(errorMessage(err)) } finally { setBusy(false) }
  }

  const items = (kind: ItemKind, what: string, worn: (id: string, hex?: string) => boolean, pic: (x: Referrals['items'][number]) => ReactNode): Entry[] =>
    r.items.filter((i) => i.kind === kind && !(gift && (i.goal || i.tier || i.set))).map((i) => ({ kind: kind as GiftKind, id: i.id, name: i.name, what, price: i.price, owned: i.owned, worn: worn(i.id), pic: pic(i), goal: i.goal, tier: i.tier, set: i.set }))
  const isUltra = (id: string) => id.startsWith('ultra')
  const allThemes: Entry[] = (state?.themes ?? []).filter((t) => !!t.price && (gift || !t.unlocked))
    .sort((a, b) => Number(b.requirement?.stat === 'shop') - Number(a.requirement?.stat === 'shop') || a.price! - b.price!)
    .map((t) => ({ kind: 'theme', id: t.id, name: isUltra(t.id) ? themeDef(t.id).name : t.name, what: isUltra(t.id) ? 'A live scene over any theme. It also unlocks MAX graphics' : 'A theme for the whole app', price: t.price!, owned: false, worn: false, pic: <span className="nx-shop-pic nx-shop-pic--theme" style={previewTokens(t.id, scheme) as CSSProperties} aria-hidden="true"><i /><i /></span> }))
  const themes = allThemes.filter((t) => !isUltra(t.id))
  const ultras = allThemes.filter((t) => isUltra(t.id))
  const sections: { title: string; list: Entry[]; wide?: boolean }[] = [
    { title: 'Picture effects', list: r.effects.map((e) => ({ kind: 'effect', id: e.id, name: EFFECT_NAMES[e.id], what: 'A ring around the profile picture', price: e.price, owned: e.owned, worn: r.effect === e.id,
      pic: <Avatar size="lg" name={who.displayName} src={who.avatarUrl ?? undefined} color={who.avatarColor} effect={e.id} /> })) },
    { title: 'Titles', wide: true, list: items('title', 'Shows next to the name', (id) => r.wearing.title === id, () => null) },
    { title: 'Wealth tags', wide: true, list: items('tag' as ItemKind, 'A tag next to the name. You keep it even if your credits drop later', (id) => r.wearing.tag === id, () => null) },
    { title: 'Bubble colours', list: items('bubble', 'Everyone sees these messages in this colour', (id) => r.wearing.bubble === id, (x) => <span className="nx-bub-demo" style={{ ['--nx-bub' as string]: x.hex } as CSSProperties}>Hey!</span>) },
    { title: 'Send animations', list: items('send', 'Plays for everyone in the chat when a message is sent', (id) => r.wearing.send === id, (x) => <FxDemo fx={x.id} />) },
    { title: 'Name colours', wide: true, list: r.colors.map((x) => ({ kind: 'color', id: x.id, name: cap(x.id), what: 'The name shows in this colour in every chat', price: x.price, owned: x.owned, worn: r.color === x.hex,
      pic: <strong {...nameColorProps({ nameColor: x.hex })}>{who.displayName}</strong> })) },
    { title: 'Notification sounds', list: items('sound', 'A sound for new messages', (id) => tone === id, () => <Icon name="bell" size={26} />) },
    { title: 'ULTRA effects', list: ultras },
    { title: 'Themes', list: themes },
  ]

  return (
    <>
      <Tabs aria-label="Who is it for" value={mode} onChange={setMode} tabs={[{ id: 'me', label: 'For me' }, { id: 'gift', label: 'Send a gift' }]} />
      {gift && (friends.length === 0 ? <p className="nx-muted-text">Start a direct chat with a friend first, then you can send them gifts.</p> : (
        <section>
          <h3>Who is it for?</h3>
          <div className="nx-online" role="radiogroup" aria-label="Friend" data-testid="gift-friends">
            {friends.map((f) => (
              <button key={f.conv.id} type="button" role="radio" aria-checked={toId === f.user!.id} data-testid={`gift-to-${f.user!.id}`} onClick={() => setToId(f.user!.id)}>
                <Avatar size="lg" name={f.user!.displayName} src={f.user!.avatarUrl ?? undefined} color={f.user!.avatarColor} /><span>{f.user!.displayName}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {(!gift || friend) && sections.filter((s) => s.list.length).map((s) => (
        <section key={s.title}>
          <h3>{s.title}</h3>
          <div className={s.wide ? 'nx-inv-colors' : s.list[0].kind === 'theme' ? 'nx-shop' : 'nx-inv-fx'} data-testid={s.list === ultras ? 'shop-ultra' : `shop-${s.list[0].kind}`}>
            {s.list.map((e) => {
              const status = gift ? `${e.price.toLocaleString()} credits` : e.worn ? 'On' : e.owned ? 'Owned' : e.goal ? 'Group goal' : e.set ? `${e.set} set` : e.tier ? `Have ${e.tier.toLocaleString()}, costs ${e.price.toLocaleString()}` : `${e.price.toLocaleString()} credits`
              const need = Math.max(e.price, e.tier ?? 0)
              const theme = e.kind === 'theme'
              return (
                <button key={e.id} type="button" className={s.wide ? undefined : theme ? 'nx-shop-item' : 'nx-inv-fx-opt'} aria-pressed={gift ? undefined : e.worn} aria-label={`${e.name}, ${status}`}
                  disabled={busy} data-short={(gift || !e.owned) && r.credits < need ? '' : undefined} data-testid={theme ? `shop-theme-${e.id}` : `${e.kind}-${e.id}`}
                  onClick={() => { if (e.set && !e.owned) toast.info(`Trade in the ${e.set} set in Items to unlock this`); else if (e.goal && !e.owned) toast.info(`Get ${e.goal} people active in one of your groups in the same week to unlock this`); else if ((gift || !e.owned) && r.credits < need) { if (e.kind === 'sound') playTone(e.id as SoundTone, getNotifSettings().volume || 0.6); toast.info(`You need ${(need - r.credits).toLocaleString()} more credits for that`) } else void act(e) }}>
                  {e.kind === 'color' ? <>{e.pic}<span>{status}</span></> : s.wide ? <><strong>{e.name}</strong><span>{status}</span></>
                    : theme ? <>{e.pic}<span className="nx-shop-label"><strong>{e.name}</strong><span>{status}</span></span></>
                      : <><span className="nx-tile-pic">{e.pic}</span><strong>{e.name}</strong><span>{status}</span></>}
                </button>
              )
            })}
          </div>
          {s.title === 'Themes' && !gift && <Button variant="secondary" data-testid="credits-themes" onClick={() => { onClose(); openSettings('appearance') }}>Wear or preview themes</Button>}
        </section>
      ))}
    </>
  )
}
