// ---- schedule ---- Composer clock button (send later) and the "N scheduled" chip listing pending messages.
// Talks to POST /api/conversations/:id/scheduled, GET /api/scheduled, PATCH/DELETE /api/scheduled/:id.
import { useEffect, useRef, useState } from 'react'
import { errorMessage, req } from '../../api'
import { Icon, IconButton } from '../Icon'
import '../../schedule.css'

export interface ScheduledMessage {
  id: number
  conversationId: number
  body: string
  replyToId: number | null
  sendAt: number
  createdAt: number
}

/** Fired on window after any schedule create/edit/cancel so every chip in the page refreshes. */
const CHANGED = 'sillychat:scheduled-changed'
const notifyChanged = () => window.dispatchEvent(new Event(CHANGED))

const MIN_LEAD_MS = 60 * 1000

/** Local datetime-local value ("YYYY-MM-DDTHH:mm") for a timestamp. */
function toLocalInput(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

function at(hours: number, minutes: number, dayOffset: number): number {
  const d = new Date()
  d.setDate(d.getDate() + dayOffset)
  d.setHours(hours, minutes, 0, 0)
  return d.getTime()
}

function formatWhen(ts: number): string {
  return new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' })
}

export function ScheduleButton({
  conversationId,
  body,
  disabled,
  onScheduled,
}: {
  conversationId: number
  body: string
  disabled?: boolean
  onScheduled: () => void
}) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const schedule = async (sendAt: number) => {
    const text = body.trim()
    if (!text) {
      setError('Type a message first')
      return
    }
    if (!Number.isFinite(sendAt) || sendAt < Date.now() + MIN_LEAD_MS) {
      setError('Pick a time at least 1 minute ahead')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await req('POST', `/conversations/${conversationId}/scheduled`, { body: text, sendAt })
      setOpen(false)
      setCustom('')
      onScheduled()
      notifyChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const now = Date.now()
  const options: { label: string; sendAt: number }[] = [
    { label: 'In 1 hour', sendAt: now + 60 * 60 * 1000 },
    { label: 'Tonight at 8 PM', sendAt: at(20, 0, at(20, 0, 0) > now + MIN_LEAD_MS ? 0 : 1) },
    { label: 'Tomorrow at 9 AM', sendAt: at(9, 0, 1) },
  ]

  return (
    <span className="sched-wrap" ref={wrapRef}>
      <IconButton
        label="Schedule message"
        testid="schedule-button"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="clock" />
      </IconButton>
      {open && (
        <div className="sched-pop" role="dialog" aria-label="Schedule message" data-testid="schedule-popover">
          <h4>Send later</h4>
          {options.map((o) => (
            <button key={o.label} type="button" className="sched-opt" disabled={busy} onClick={() => void schedule(o.sendAt)}>
              {o.label} <span className="sched-item-when">· {formatWhen(o.sendAt)}</span>
            </button>
          ))}
          <div className="sched-custom">
            <input
              type="datetime-local"
              aria-label="Custom send time"
              data-testid="schedule-custom-input"
              min={toLocalInput(now + MIN_LEAD_MS)}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
            <button
              type="button"
              className="sched-go"
              data-testid="schedule-custom-go"
              disabled={busy || !custom}
              onClick={() => void schedule(new Date(custom).getTime())}
            >
              Schedule
            </button>
          </div>
          {error && <div className="sched-err" role="alert" data-testid="schedule-error">{error}</div>}
        </div>
      )}
    </span>
  )
}

export function ScheduledChip({ conversationId }: { conversationId: number }) {
  const [items, setItems] = useState<ScheduledMessage[]>([])
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<{ id: number; body: string; when: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  // A slow response for the conversation the viewer just left must not overwrite the one now open.
  const currentConv = useRef(conversationId)
  currentConv.current = conversationId

  const load = async () => {
    try {
      const res = await req<{ scheduled: ScheduledMessage[] }>('GET', `/scheduled?conversationId=${conversationId}`)
      if (currentConv.current !== conversationId) return
      setItems(res.scheduled)
    } catch {
      /* Keep the last known list; a transient failure should not hide pending messages. */
    }
  }

  useEffect(() => {
    void load()
    const onChange = () => void load()
    window.addEventListener(CHANGED, onChange)
    // Delivery happens server-side, so a pending message disappears on its own; poll to notice.
    const t = window.setInterval(() => void load(), 20_000)
    return () => {
      window.removeEventListener(CHANGED, onChange)
      window.clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId])

  const cancel = async (id: number) => {
    setError(null)
    try {
      await req('DELETE', `/scheduled/${id}`)
      notifyChanged()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const saveEdit = async () => {
    if (!editing) return
    const text = editing.body.trim()
    const sendAt = new Date(editing.when).getTime()
    if (!text) return setError('Message cannot be empty')
    if (!Number.isFinite(sendAt) || sendAt < Date.now() + MIN_LEAD_MS) return setError('Pick a time at least 1 minute ahead')
    try {
      await req('PATCH', `/scheduled/${editing.id}`, { body: text, sendAt })
      setEditing(null)
      setError(null)
      notifyChanged()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  if (items.length === 0) return null

  return (
    <div className="sched-chip-bar">
      <button type="button" className="sched-chip" data-testid="scheduled-chip" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {items.length} scheduled
      </button>
      {open && (
        <ul className="sched-list" aria-label="Scheduled messages" data-testid="scheduled-list">
          {items.map((m) =>
            editing?.id === m.id ? (
              <li key={m.id} className="sched-item" data-testid="scheduled-item-editing">
                <div className="sched-edit">
                  <textarea
                    aria-label="Edit scheduled message"
                    rows={2}
                    value={editing.body}
                    onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                  />
                  <input
                    type="datetime-local"
                    aria-label="Edit send time"
                    value={editing.when}
                    onChange={(e) => setEditing({ ...editing, when: e.target.value })}
                  />
                </div>
                {error && <div className="sched-err" role="alert">{error}</div>}
                <div className="sched-item-actions">
                  <button type="button" onClick={() => void saveEdit()}>Save</button>
                  <button type="button" onClick={() => { setEditing(null); setError(null) }}>Close</button>
                </div>
              </li>
            ) : (
              <li key={m.id} className="sched-item" data-testid="scheduled-item">
                <span className="sched-item-when">{formatWhen(m.sendAt)}</span>
                <span className="sched-item-body" title={m.body}>{m.body}</span>
                <div className="sched-item-actions">
                  <button type="button" data-testid="scheduled-edit" onClick={() => setEditing({ id: m.id, body: m.body, when: toLocalInput(m.sendAt) })}>
                    Edit
                  </button>
                  <button type="button" className="danger" data-testid="scheduled-cancel" onClick={() => void cancel(m.id)}>
                    Cancel
                  </button>
                </div>
              </li>
            ),
          )}
          {error && !editing && <li className="sched-err" role="alert">{error}</li>}
        </ul>
      )}
    </div>
  )
}
