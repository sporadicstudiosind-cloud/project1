import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { Icon } from '../Icon'

const HOLD_MS = 520

/* ---------------------------------------------------------------------------
   Press-and-hold send button. A short press sends; holding fills a ring and
   then opens the schedule wheel. Right-click (or Ctrl+Shift+Enter in the box)
   opens it too, so it works without a long press.
   --------------------------------------------------------------------------- */
export function HoldSendButton({
  canSend,
  canSchedule,
  title,
  onSend,
  onHold,
}: {
  canSend: boolean
  canSchedule: boolean
  title: string
  onSend: () => void
  onHold: () => void
}) {
  const [holding, setHolding] = useState(false)
  const timer = useRef<number | null>(null)
  const fired = useRef(false)

  const clear = () => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = null
    setHolding(false)
  }
  useEffect(() => clear, [])

  const down = (e: RPointerEvent<HTMLButtonElement>) => {
    if (!canSend || !canSchedule || e.button !== 0) return
    fired.current = false
    setHolding(true)
    timer.current = window.setTimeout(() => {
      fired.current = true
      setHolding(false)
      try { navigator.vibrate?.(12) } catch { /* not supported */ }
      onHold()
    }, HOLD_MS)
  }

  return (
    <button
      type="button"
      className={`send-btn hold-send${holding ? ' is-holding' : ''}`}
      data-testid="message-send"
      aria-label="Send message"
      aria-description={canSchedule ? 'Press and hold for effects and scheduling' : undefined}
      title={canSchedule ? `${title} · hold for effects or to schedule` : title}
      disabled={!canSend}
      style={{ ['--hold-ms' as string]: `${HOLD_MS}ms` }}
      onPointerDown={down}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onContextMenu={(e) => {
        if (!canSend || !canSchedule) return
        e.preventDefault()
        clear()
        fired.current = true
        onHold()
      }}
      onClick={() => {
        if (fired.current) { fired.current = false; return }
        onSend()
      }}
    >
      <svg className="hold-ring" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="20" /></svg>
      <Icon name="send" />
    </button>
  )
}
