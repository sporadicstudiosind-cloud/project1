import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import { errorMessage, req } from '../../api'
import { Icon } from '../Icon'
import '../../schedulewheel.css'

const ITEM = 36 // px per wheel row; keep in step with .sw-item height
const HOLD_MS = 520
const MIN_LEAD_MS = 60 * 1000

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

/* ---------------------------------------------------------------------------
   One wheel column: a scroll-snapped list whose rows tilt away from the
   centre like a drum. Selection is whichever row sits in the centre band.
   --------------------------------------------------------------------------- */
function Wheel({
  items,
  index,
  onChange,
  label,
  width,
}: {
  items: string[]
  index: number
  onChange: (i: number) => void
  label: string
  width: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const settle = useRef<number | null>(null)
  const frame = useRef<number | null>(null)

  const paint = () => {
    const el = ref.current
    if (!el) return
    const center = el.scrollTop / ITEM
    el.querySelectorAll<HTMLElement>('.sw-item').forEach((row, i) => {
      const d = Math.max(-3, Math.min(3, i - center))
      row.style.transform = `rotateX(${d * -22}deg) translateZ(0)`
      row.style.opacity = String(Math.max(0.18, 1 - Math.abs(d) * 0.28))
    })
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = index * ITEM
    paint()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length])

  const onScroll = () => {
    if (frame.current == null) frame.current = requestAnimationFrame(() => { frame.current = null; paint() })
    if (settle.current) window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => {
      const el = ref.current
      if (!el) return
      const i = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / ITEM)))
      if (i !== index) onChange(i)
    }, 90)
  }

  const step = (delta: number) => {
    const i = Math.max(0, Math.min(items.length - 1, index + delta))
    ref.current?.scrollTo({ top: i * ITEM, behavior: 'smooth' })
    onChange(i)
  }

  return (
    <div
      className="sw-wheel"
      ref={ref}
      style={{ width }}
      role="listbox"
      tabIndex={0}
      aria-label={label}
      aria-activedescendant={undefined}
      onScroll={onScroll}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); step(1) }
        if (e.key === 'ArrowUp') { e.preventDefault(); step(-1) }
      }}
    >
      <div className="sw-pad" />
      {items.map((t, i) => (
        <div
          key={i}
          className={`sw-item${i === index ? ' is-sel' : ''}`}
          role="option"
          aria-selected={i === index}
          onClick={() => {
            ref.current?.scrollTo({ top: i * ITEM, behavior: 'smooth' })
            onChange(i)
          }}
        >
          {t}
        </div>
      ))}
      <div className="sw-pad" />
    </div>
  )
}

const DAYS = 30
const HOURS = Array.from({ length: 12 }, (_, i) => String(i === 0 ? 12 : i))
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'))
const AMPM = ['AM', 'PM']

function startOfDay(t: number) {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Picker for when a message sends: day, hour, minute, AM/PM. */
export function ScheduleWheel({
  conversationId,
  body,
  onClose,
  onScheduled,
  top,
}: {
  conversationId: number
  body: string
  onClose: () => void
  onScheduled: () => void
  /** Shown above the wheel (send effects). */
  top?: ReactNode
}) {
  const today = useMemo(() => startOfDay(Date.now()), [])
  const dayLabels = useMemo(
    () =>
      Array.from({ length: DAYS }, (_, i) => {
        if (i === 0) return 'Today'
        if (i === 1) return 'Tomorrow'
        return new Date(today + i * 86400000).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
      }),
    [today],
  )

  // Start one hour ahead, rounded up to the next 5 minutes.
  const init = useMemo(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000)
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0)
    const day = Math.round((startOfDay(d.getTime()) - today) / 86400000)
    const h = d.getHours()
    return { day: Math.min(day, DAYS - 1), hour: h % 12, minute: d.getMinutes() / 5 >= 12 ? 0 : d.getMinutes() / 5, pm: h >= 12 ? 1 : 0 }
  }, [today])

  const [day, setDay] = useState(init.day)
  const [hour, setHour] = useState(init.hour)
  const [minute, setMinute] = useState(init.minute)
  const [pm, setPm] = useState(init.pm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  const sendAt = today + day * 86400000 + ((hour % 12) + pm * 12) * 3600000 + minute * 5 * 60000
  const tooSoon = sendAt < Date.now() + MIN_LEAD_MS

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    const onDown = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) onClose() }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    boxRef.current?.querySelector<HTMLElement>('.sw-wheel')?.focus()
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [onClose])

  const submit = async () => {
    if (tooSoon) { setError('Pick a time at least 1 minute from now'); return }
    setBusy(true)
    setError(null)
    try {
      await req('POST', `/conversations/${conversationId}/scheduled`, { body: body.trim(), sendAt })
      window.dispatchEvent(new Event('sillychat:scheduled-changed'))
      onScheduled()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  const when = new Date(sendAt)
  const summary = `${dayLabels[day]} at ${when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`

  return (
    <div className="sw-pop" ref={boxRef} role="dialog" aria-label={top ? 'Send options' : 'Schedule message'} data-testid="schedule-wheel">
      {top && <><div className="sw-head"><span className="sw-title">Send with an effect</span></div>{top}</>}
      <div className="sw-head">
        <span className="sw-title">Schedule message</span>
        <span className={`sw-summary${tooSoon ? ' is-bad' : ''}`}>{tooSoon ? 'That time has passed' : summary}</span>
      </div>
      <div className="sw-wheels">
        <div className="sw-band" aria-hidden="true" />
        <Wheel items={dayLabels} index={day} onChange={setDay} label="Day" width={128} />
        <Wheel items={HOURS} index={hour} onChange={setHour} label="Hour" width={46} />
        <span className="sw-colon" aria-hidden="true">:</span>
        <Wheel items={MINUTES} index={minute} onChange={setMinute} label="Minute" width={46} />
        <Wheel items={AMPM} index={pm} onChange={setPm} label="AM or PM" width={50} />
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="sw-actions">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" data-testid="schedule-confirm" disabled={busy || tooSoon} onClick={() => void submit()}>
          {busy ? 'Scheduling…' : 'Schedule'}
        </button>
      </div>
    </div>
  )
}
