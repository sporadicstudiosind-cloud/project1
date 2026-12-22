import { useState, type CSSProperties } from 'react'
import { errorMessage } from '../../api'
import { buyTheme } from '../../invite'
import { useResolvedTheme } from '../../theme'
import { confirmDialog, toast } from '../../ui'
import { loadThemeState, useThemeState } from '../themes/state'
import { previewTokens } from '../themes/tokens'

/** The themes I do not have yet, shop-only ones first, bought right here. */
export function ShopThemes({ credits }: { credits: number }) {
  const scheme = useResolvedTheme()
  const { state } = useThemeState()
  const [busy, setBusy] = useState(false)
  if (!state) return null
  const list = state.themes.filter((t) => !t.unlocked && !!t.price)
    .sort((a, b) => Number(b.requirement?.stat === 'shop') - Number(a.requirement?.stat === 'shop') || a.price! - b.price!)
  if (!list.length) return <p className="nx-muted-text">You have every theme.</p>
  const buy = async (id: string, name: string, price: number) => {
    if (!(await confirmDialog({ title: `Get ${name} for ${price} credits?`, body: 'It is yours to keep. Put it on in Settings, Appearance.', confirmLabel: 'Get it' }))) return
    setBusy(true)
    try { await buyTheme(id); await loadThemeState(true); toast.success(`${name} is yours`) } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <div className="nx-shop" data-testid="shop-themes">
      {list.map((t) => (
        <button key={t.id} type="button" className="nx-shop-item" disabled={busy || credits < t.price!} data-testid={`shop-theme-${t.id}`} onClick={() => void buy(t.id, t.name, t.price!)}>
          <span className="nx-shop-pic nx-shop-pic--theme" style={previewTokens(t.id, scheme) as CSSProperties} aria-hidden="true"><i /><i /></span>
          <span className="nx-shop-label"><strong>{t.name}</strong><span data-afford={credits >= t.price! ? '' : undefined}>{t.price} credits</span></span>
        </button>
      ))}
    </div>
  )
}
