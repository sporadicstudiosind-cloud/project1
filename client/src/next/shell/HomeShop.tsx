import { useEffect, useState, type CSSProperties } from 'react'
import { actions } from '../../actions'
import { openSettings } from '../../components/settings/openSettings'
import { EFFECT_NAMES, openCredits, useReferrals } from '../../invite'
import type { ThemeState } from '../../palette'
import { useResolvedTheme } from '../../theme'
import type { Conversation, Me } from '../../types'
import { Avatar } from '../../ds'
import { loadThemeState } from '../themes/state'
import { previewTokens } from '../themes/tokens'

/** Home: friends who are online right now, one tap from their chat. Hidden when nobody is. */
export function OnlineNow({ list, meId }: { list: Conversation[]; meId: number }) {
  const on = list.filter((c) => c.type === 'dm').map((c) => ({ c, u: c.members.find((m) => m.id !== meId) })).filter((x) => x.u?.online).slice(0, 12)
  if (!on.length) return null
  return (
    <section className="nx-home-sec">
      <h2>Online now</h2>
      <div className="nx-online" data-testid="home-online">
        {on.map(({ c, u }) => (
          <button key={c.id} type="button" onClick={() => void actions.openConversation(c.id)}>
            <Avatar size="lg" name={u!.displayName} src={u!.avatarUrl ?? undefined} color={u!.avatarColor} status="online" effect={u!.pfpEffect ?? undefined} />
            <span>{u!.displayName}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

/** Home: two effects (on your own picture) and two themes you do not have yet, a different pick each day. */
export function HomeShop({ me }: { me: Me }) {
  const r = useReferrals()
  const scheme = useResolvedTheme()
  const [state, setState] = useState<ThemeState | null>(null)
  useEffect(() => { loadThemeState().then(setState, () => undefined) }, [])
  if (!r || !state) return null
  const day = Math.floor(Date.now() / 86_400_000)
  const two = <T,>(a: T[]) => (a.length <= 2 ? a : [a[day % a.length], a[(day + 1) % a.length]])
  const effects = two(r.effects.filter((e) => !e.owned))
  const themes = two(state.themes.filter((t) => !t.unlocked && t.requirement?.stat === 'shop'))
  if (!effects.length && !themes.length) return null
  const price = (n: number) => <span data-afford={r.credits >= n ? '' : undefined}>{n.toLocaleString()} credits</span>
  return (
    <section className="nx-home-sec">
      <h2>In the shop <button type="button" className="nx-home-more" data-testid="home-shop-all" onClick={() => openCredits('shop')}>See all</button></h2>
      <div className="nx-shop" data-testid="home-shop">
        {themes.map((t) => (
          <button key={t.id} type="button" className="nx-shop-item" onClick={() => openSettings('appearance')}>
            <span className="nx-shop-pic nx-shop-pic--theme" style={previewTokens(t.id, scheme) as CSSProperties} aria-hidden="true"><i /><i /></span>
            <span className="nx-shop-label"><strong>{t.name} {t.id.startsWith('ultra') ? 'ULTRA' : 'theme'}</strong>{price(t.price ?? 0)}</span>
          </button>
        ))}
        {effects.map((e) => (
          <button key={e.id} type="button" className="nx-shop-item" onClick={() => openCredits('shop')}>
            <span className="nx-shop-pic" aria-hidden="true"><Avatar size="lg" name={me.displayName} src={me.avatarUrl ?? undefined} color={me.avatarColor} effect={e.id} /></span>
            <span className="nx-shop-label"><strong>{EFFECT_NAMES[e.id]} effect</strong>{price(e.price)}</span>
          </button>
        ))}
      </div>
    </section>
  )
}
