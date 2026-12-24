import { useEffect, useState } from 'react'
import { errorMessage } from '../../api'
import { Button } from '../../ds'
import { loadReferrals, openCredits, type Referrals } from '../../invite'
import { buyLoot, claimLoot, itemInfo, loadLoot, sellLoot, tradeSet, useLoot, type Loot } from '../../loot'
import { confirmDialog, promptDialog, toast } from '../../ui'
import './items.css'

const say = (l: Loot, ids: string[]) => ids.map((id) => { const i = itemInfo(l, id); return i ? `${i.emoji} ${i.name}` : id }).join(', ')
async function pickUp(l: Loot) {
  try { const found = await claimLoot(); if (found.length) toast.success(`You found ${say(l, found)}`) } catch (e) { toast.error(errorMessage(e)) }
}
const today = (l: Loot) => (l.sent >= l.needed ? 'You have today\'s item. A new one tomorrow.' : `Send ${l.needed - l.sent} more ${l.needed - l.sent === 1 ? 'message' : 'messages'} today to find an item.`)

/** Home: today's free item. */
export function FindCard() {
  const l = useLoot()
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState(false)
  useEffect(() => { void loadLoot().catch(() => undefined) }, [])
  if (!l || (!l.ready && !picked)) return null // nothing to pick up: nothing to show
  return (
    <section className="nx-inv-card" data-testid="find-card">
      <span className="nx-find-emoji" aria-hidden="true">{l.ready ? '🎁' : '🧺'}</span>
      <button type="button" className="nx-inv-card-text nx-inv-card-open" onClick={() => openCredits('items')}>
        <strong>{l.ready ? `${l.ready} ${l.ready === 1 ? 'item' : 'items'} to pick up` : 'Today\'s item'}</strong>
        <span>{l.ready ? 'Collect sets or sell items to other people for credits.' : today(l)}</span>
      </button>
      {l.ready > 0 && <Button size="sm" disabled={busy} data-testid="find-claim" onClick={() => { setBusy(true); setPicked(true); void pickUp(l).finally(() => setBusy(false)) }}>Pick up</Button>}
    </section>
  )
}

/** Credits sheet: my items, sets and the market. */
export function ItemsTab({ r, onInvite }: { r: Referrals; onInvite: () => void }) {
  const l = useLoot()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { loadLoot().catch((e) => setError(errorMessage(e))) }, [])
  if (!l) return <p className="nx-muted-text" role="status">{error ?? 'Loading…'}</p>

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true)
    try { await fn(); if (done) toast.success(done) } catch (e) { toast.error(errorMessage(e)); void loadLoot().catch(() => undefined) }
    void loadReferrals().catch(() => undefined)
    setBusy(false)
  }
  const mine = (item: string) => l.mine.filter((x) => x.item === item)
  const sell = async (item: string) => {
    const info = itemInfo(l, item)!, one = mine(item).find((x) => x.price === null)
    if (!one) return
    const raw = await promptDialog({ title: `Sell ${info.name}`, label: `Price in credits (up to ${info.set.cap.toLocaleString()})`, placeholder: String(Math.round(info.set.cap / 2)), confirmLabel: 'Put up for sale', testid: 'sell-price' })
    if (raw === null) return
    const price = Number(raw.replace(/[\s,]/g, ''))
    if (!Number.isInteger(price) || price < 2 || price > info.set.cap) { toast.error(`Pick a whole number from 2 to ${info.set.cap.toLocaleString()}`); return }
    await act(() => sellLoot(one.id, price), `${info.name} is for sale`)
  }
  const buy = async (m: Loot['market'][number]) => {
    const info = itemInfo(l, m.item)!
    if (r.credits < m.price) { toast.info(`You need ${(m.price - r.credits).toLocaleString()} more credits for that`); return }
    if (await confirmDialog({ title: `Buy ${info.name}?`, body: `${m.price.toLocaleString()} credits, sold by ${m.seller}.`, confirmLabel: 'Buy' })) await act(() => buyLoot(m.id, m.price), `${info.name} is yours`)
  }

  return (
    <>
      <section className="nx-find" data-testid="items-find">
        <div>
          <h3>{l.ready ? `${l.ready} ${l.ready === 1 ? 'item' : 'items'} to pick up` : 'Today\'s item'}</h3>
          <p>{l.ready ? 'Collect a set, or sell it to someone who needs it.' : today(l)} Each friend you invited who sends {l.friendNeeded} messages today finds you one more, up to {l.friendMax}{l.activeFriends ? ` (${l.activeFriends} so far)` : ''}.</p>
        </div>
        {l.ready ? <Button disabled={busy} data-testid="items-claim" onClick={() => void act(() => pickUp(l))}>Pick up</Button> : <Button variant="secondary" onClick={onInvite}>Invite a friend</Button>}
      </section>

      <section data-testid="market">
        <h3>Market</h3>
        {l.market.every((m) => m.mine) ? <p className="nx-muted-text">Nobody else is selling anything right now.</p> : (
          <ul className="nx-inv-list">
            {l.market.filter((m) => !m.mine).map((m) => {
              const i = itemInfo(l, m.item)
              return i && (
                <li key={m.id}>
                  <span className="nx-inv-emoji" aria-hidden="true">{i.emoji}</span>
                  <span className="nx-inv-who"><strong>{i.name}</strong><span>{i.set.name}, from {m.seller}</span></span>
                  <Button size="sm" variant="secondary" disabled={busy} aria-label={`Buy ${i.name} for ${m.price} credits`} data-testid={`buy-${m.item}`} onClick={() => void buy(m)}>{m.price.toLocaleString()} credits</Button>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {l.sets.map((s) => {
        const have = s.items.filter((i) => mine(i.id).some((x) => x.price === null)).length
        return (
          <section key={s.id} data-testid={`set-${s.id}`}>
            <div className="nx-set-head">
              <div><h3>{s.name}</h3><p>{s.inviteOnly ? 'One for every friend you bring in who starts chatting. ' : ''}Trade in all four for {s.reward} credits and a title.</p></div>
              {have === s.items.length && <Button size="sm" disabled={busy} data-testid={`set-trade-${s.id}`}
                onClick={() => void confirmDialog({ title: `Trade in ${s.name}?`, body: `One of each item is used up. You get ${s.reward} credits and the title, which goes in your shop.`, confirmLabel: 'Trade in' }).then((ok) => { if (ok) void act(() => tradeSet(s.id), `+${s.reward} credits and a new title`) })}>Trade in</Button>}
            </div>
            <div className="nx-items">
              {s.items.map((i) => {
                const all = mine(i.id), listed = all.find((x) => x.price !== null), free = all.some((x) => x.price === null)
                return (
                  <div key={i.id} className="nx-item" data-none={all.length ? undefined : ''} data-testid={`item-${i.id}`}>
                    <span className="nx-item-pic" aria-hidden="true">{i.emoji}</span>
                    <strong>{i.name}</strong>
                    <span>{all.length === 0 ? 'Not found yet' : listed ? `For sale at ${listed.price!.toLocaleString()}` : `You have ${all.length}`}</span>
                    {free && <Button size="sm" variant="secondary" disabled={busy} aria-label={`Sell ${i.name}`} data-testid={`sell-${i.id}`} onClick={() => void sell(i.id)}>Sell</Button>}
                    {listed && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Stop selling ${i.name}`} data-testid={`unsell-${i.id}`} onClick={() => void act(() => sellLoot(listed.id, null))}>Take back</Button>}
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </>
  )
}
