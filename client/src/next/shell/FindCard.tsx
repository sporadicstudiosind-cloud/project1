import { useEffect, useState } from 'react'
import { errorMessage } from '../../api'
import { Button } from '../../ds'
import { openCredits } from '../../invite'
import { claimLoot, itemInfo, freshLoot, useLoot, type Loot } from '../../loot'
import { toast } from '../../ui'

export const say = (l: Loot, ids: string[]) => ids.map((id) => { const i = itemInfo(l, id); return i ? `${i.emoji} ${i.name}` : id }).join(', ')
export async function pickUp(l: Loot) {
  try { const found = await claimLoot(); if (found.length) toast.success(`You found ${say(l, found)}`) } catch (e) { toast.error(errorMessage(e)) }
}
export const today = (l: Loot) => (l.sent >= l.needed ? 'You have today\'s item. A new one tomorrow.' : `Send ${l.needed - l.sent} more ${l.needed - l.sent === 1 ? 'message' : 'messages'} today to find an item.`)

/** Home: today's free item. */
export function FindCard() {
  const l = useLoot()
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState(false)
  useEffect(() => { void freshLoot().catch(() => undefined) }, [])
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
