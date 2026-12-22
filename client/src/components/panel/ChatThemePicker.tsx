import { THEME_BY_ID } from '../../next/themes/data'
import { hasShop } from '../../invite'
import { openSettings } from '../settings/SettingsLauncher'
import { useEffect, useState } from 'react'
import { api, errorMessage, req } from '../../api'
import { SWATCH } from '../../palette'
import { toast } from '../../ui'
import type { Conversation } from '../../types'

interface Option { id: string; name: string; availableForAll: boolean }

/** Per-chat theme: any member can pick one that every member has unlocked. */
export function ChatThemePicker({ conv }: { conv: Conversation }) {
  const [options, setOptions] = useState<Option[]>([])
  const [busy, setBusy] = useState(false)
  const [canOverride, setCanOverride] = useState(false)
  const current = conv.theme ?? null

  useEffect(() => {
    let live = true
    req<{ themes: Option[]; current: string | null }>('GET', `/conversations/${conv.id}/themes`)
      .then((r) => { if (live) { setOptions(r.themes); setCanOverride(!!(r as { canOverride?: boolean }).canOverride) } })
      .catch(() => { if (live) setOptions([]) })
    return () => { live = false }
  }, [conv.id, current])

  const pick = async (theme: string | null) => {
    if (busy || theme === current) return
    setBusy(true)
    try {
      await api.updateConversation(conv.id, { theme })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // The suggestion box is staff-edited; other members see the picker disabled by the server's 403 message.
  return (
    <section className="sp-section" aria-label="Chat theme" data-testid="chat-theme-picker">
      <div className="sp-section-title">Chat theme</div>
      <div className="ctp-grid">
        <button
          type="button"
          className={`ctp-tile ctp-default${current === null ? ' is-active' : ''}`}
          data-testid="chat-theme-default"
          aria-pressed={current === null}
          disabled={busy}
          onClick={() => void pick(null)}
        >
          Default
        </button>
        {options.map((o) => {
          const seed = THEME_BY_ID[o.id]?.light
          const sw = SWATCH[o.id] ?? (seed ? [seed[0], seed[1], seed[3], seed[5]] : SWATCH.bubblegum)
          const active = current === o.id
          return (
            <button
              key={o.id}
              type="button"
              className={`ctp-tile${active ? ' is-active' : ''}${o.availableForAll ? '' : ' is-locked'}`}
              data-testid={`chat-theme-${o.id}`}
              aria-pressed={active}
              aria-label={o.name}
              title={o.availableForAll ? o.name : canOverride ? `${o.name} (staff override: not everyone has it)` : 'Not everyone has this yet'}
              disabled={busy || (!o.availableForAll && !canOverride)}
              onClick={() => void pick(o.id)}
            >
              <span className="ctp-sw" style={{ background: `linear-gradient(135deg, ${sw[0]} 0 45%, ${sw[2]} 45% 75%, ${sw[3]} 75%)` }} />
              <span className="ctp-name">{o.name}</span>
            </button>
          )
        })}
      </div>
      {hasShop() && <button type="button" className="btn ghost small" style={{ marginTop: 10 }} data-testid="chat-theme-more" onClick={() => openSettings('appearance')}>Get more themes</button>}
    </section>
  )
}
