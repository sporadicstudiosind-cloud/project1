import { useEffect, useRef, useState } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import type { CustomStatus, Me } from '../../types'
import { EmojiPicker } from '../chat/EmojiPicker'
import { Avatar, PresenceDot } from '../Avatar'
import { Icon } from '../Icon'

export const CUSTOM_STATUS_MAX_TEXT = 80

export type ClearAfter = 'keep' | 'never' | '30m' | '1h' | '4h' | 'today' | 'week'

const CLEAR_OPTIONS: { value: Exclude<ClearAfter, 'keep'>; label: string }[] = [
  { value: 'never', label: 'Never' },
  { value: '30m', label: '30 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '4h', label: '4 hours' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
]

/**
 * Epoch ms when the status expires for a clear-after choice, or null for "until cleared".
 * "today" ends at 23:59:59.999 local time; "this week" ends Sunday at 23:59:59.999 local time.
 * "keep" reuses the status's current expiry (`keep`).
 */
export function expiresFor(choice: ClearAfter, now: Date = new Date(), keep: number | null = null): number | null {
  switch (choice) {
    case 'never':
      return null
    case 'keep':
      return keep
    case '30m':
      return now.getTime() + 30 * 60_000
    case '1h':
      return now.getTime() + 60 * 60_000
    case '4h':
      return now.getTime() + 4 * 60 * 60_000
    case 'today': {
      const end = new Date(now)
      end.setHours(23, 59, 59, 999)
      return end.getTime()
    }
    case 'week': {
      const end = new Date(now)
      end.setDate(end.getDate() + ((7 - end.getDay()) % 7))
      end.setHours(23, 59, 59, 999)
      return end.getTime()
    }
  }
}

/** Short local time for an expiry: "3:45 PM" today, otherwise "Mon 3:45 PM". */
export function formatUntil(ts: number, now: Date = new Date()): string {
  const d = new Date(ts)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return time
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

interface Notice {
  ok: boolean
  text: string
}

/** Profile-section editor for the custom status (PATCH /api/users/me {customStatus}). */
export function CustomStatusEditor({ me }: { me: Me }) {
  const current: CustomStatus | null = me.customStatus ?? null
  const [text, setText] = useState(current?.text ?? '')
  const [emoji, setEmoji] = useState(current?.emoji ?? '')
  const [clearAfter, setClearAfter] = useState<ClearAfter>(current?.expiresAt ? 'keep' : 'never')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const pickerRef = useRef<HTMLDivElement>(null)

  // Reset the draft whenever the saved status changes (saved here, cleared, or expired on another device).
  const savedKey = `${current?.text ?? ''}\u0000${current?.emoji ?? ''}\u0000${current?.expiresAt ?? ''}`
  useEffect(() => {
    setText(current?.text ?? '')
    setEmoji(current?.emoji ?? '')
    setClearAfter(current?.expiresAt ? 'keep' : 'never')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey])

  useEffect(() => {
    if (!pickerOpen) return
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [pickerOpen])

  const trimmed = text.trim()
  const draftExpiry = expiresFor(clearAfter, new Date(), current?.expiresAt ?? null)

  const save = async () => {
    if (!trimmed) {
      setNotice({ ok: false, text: 'Add some text for your status' })
      return
    }
    setSaving(true)
    setNotice(null)
    try {
      const { user } = await api.setCustomStatus({ text: trimmed, emoji, expiresAt: draftExpiry })
      actions.applyUser(user)
      setNotice({ ok: true, text: 'Status set' })
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) })
    } finally {
      setSaving(false)
    }
  }

  const clear = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const { user } = await api.setCustomStatus(null)
      actions.applyUser(user)
      setNotice({ ok: true, text: 'Status cleared' })
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) })
    } finally {
      setSaving(false)
    }
  }

  const keepOption = current?.expiresAt
    ? { value: 'keep' as const, label: `Keep current (until ${formatUntil(current.expiresAt)})` }
    : null

  const previewUntil =
    clearAfter === 'never' || draftExpiry === null ? 'Stays until you clear it' : `Clears ${formatUntil(draftExpiry)}`

  return (
    <div className="custom-status" data-testid="custom-status-editor">
      <div className="custom-status-row">
        <div className="custom-status-emoji" ref={pickerRef}>
          <button
            type="button"
            className="emoji-trigger"
            data-testid="custom-status-emoji"
            aria-label={emoji ? `Emoji ${emoji}. Change emoji` : 'Choose an emoji'}
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen((open) => !open)}
          >
            {emoji ? <span aria-hidden="true">{emoji}</span> : <Icon name="smile" size={18} />}
          </button>
          {emoji && (
            <button
              type="button"
              className="btn ghost small"
              aria-label="Remove emoji"
              onClick={() => setEmoji('')}
            >
              <Icon name="close" size={14} />
            </button>
          )}
          {pickerOpen && (
            <div className="custom-status-picker">
              <EmojiPicker
                onPick={(picked: string) => {
                  setEmoji(picked)
                  setPickerOpen(false)
                }}
                onClose={() => setPickerOpen(false)}
              />
            </div>
          )}
        </div>
        <label className="field grow">
          <span className="label">Status text</span>
          <input
            className="input"
            data-testid="custom-status-text"
            maxLength={CUSTOM_STATUS_MAX_TEXT}
            placeholder="What's happening?"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
      </div>
      <div className="field-hint" aria-live="off">
        {text.length}/{CUSTOM_STATUS_MAX_TEXT}
      </div>

      <div className="custom-status-row">
        <label className="field grow">
          <span className="label">Clear after</span>
          <select
            className="input"
            data-testid="custom-status-expiry"
            value={clearAfter}
            onChange={(e) => setClearAfter(e.target.value as ClearAfter)}
          >
            {keepOption && <option value={keepOption.value}>{keepOption.label}</option>}
            {CLEAR_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="custom-status-preview" data-testid="custom-status-preview">
        <div className="preview-label muted-text">How others see you</div>
        <div className="preview-card">
          <div className="preview-avatar">
            <Avatar name={me.displayName} color={me.avatarColor} url={me.avatarUrl} size={36} />
            <PresenceDot user={{ online: me.status !== 'invisible', status: me.status, lastSeen: null }} />
          </div>
          <div className="preview-body">
            <div className="preview-name">{me.displayName}</div>
            {trimmed ? (
              <div className="status-chip">
                {emoji && <span aria-hidden="true">{emoji}</span>}
                <span>{trimmed}</span>
              </div>
            ) : (
              <div className="muted-text">No custom status</div>
            )}
            {trimmed && <div className="muted-text">{previewUntil}</div>}
          </div>
        </div>
      </div>

      {notice && <div className={notice.ok ? 'notice-ok' : 'form-error'}>{notice.text}</div>}
      <div className="custom-status-actions">
        {current && (
          <button type="button" className="btn ghost" data-testid="custom-status-clear" disabled={saving} onClick={() => void clear()}>
            Clear status
          </button>
        )}
        <button
          type="button"
          className="btn primary"
          data-testid="custom-status-save"
          disabled={saving || !trimmed}
          onClick={() => void save()}
        >
          Set status
        </button>
      </div>
    </div>
  )
}
