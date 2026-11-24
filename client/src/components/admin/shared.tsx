import { cloneElement, useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react'
import { ApiError, errorMessage } from '../../api'
import { confirmDialog, promptDialog, toast, Tooltip } from '../../ui'
import type { Severity } from '../../types'

export function ShieldIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

export function FlagIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
      <path d="M4 22v-7" />
    </svg>
  )
}

export function fmtDateTime(ms: number | null | undefined): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function fmtDate(ms: number | null | undefined): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' })
}

const DAY_MS = 86_400_000
const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', DAY_MS],
  ['hour', 3_600_000],
  ['minute', 60_000],
]

/** "just now", "5 minutes ago", "in 2 hours"; falls back to the date for anything older than a month. */
export function relativeTime(ms: number | null | undefined, now: number = Date.now()): string {
  if (!ms) return '—'
  const diff = ms - now
  const abs = Math.abs(diff)
  if (abs >= 30 * DAY_MS) return fmtDate(ms)
  if (abs < 45_000) return 'just now'
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size) return rtf.format(Math.round(diff / size), unit)
  }
  return rtf.format(Math.round(diff / 60_000), 'minute')
}

/** Display name when it differs from the username, e.g. "Grace Hopper (grace)"; otherwise the username. */
export function userLabel(user: { username: string; displayName?: string | null }): string {
  const name = user.displayName?.trim()
  return name && name !== user.username ? `${name} (${user.username})` : user.username
}

export function SeverityChip({ severity }: { severity: Severity }) {
  return (
    <span className={`sev-chip sev-${severity}`} data-severity={severity}>
      {severity}
    </span>
  )
}

export type ChipTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent'

/** Status chip with a semantic tone. Text uses the *-text tokens, so it passes contrast on surfaces. */
export function StatusChip({ tone = 'neutral', title, children }: { tone?: ChipTone; title?: string; children: ReactNode }) {
  return (
    <span className={`status-chip tone-${tone}`} title={title}>
      {children}
    </span>
  )
}

// ---- v4:CLIENT-ADMIN ----
/**
 * Wraps a control the account may not use. The control stays visible but disabled, and hovering or focusing
 * the wrapper explains which permission or rule is missing. Renders the child unchanged when `allowed`.
 */
export function Guard({ allowed, reason, children }: { allowed: boolean; reason: string | null; children: ReactElement<{ disabled?: boolean }> }) {
  if (allowed || !reason) return children
  return (
    <Tooltip label={reason}>
      <span className="guard-wrap" tabIndex={0}>
        {cloneElement(children, { disabled: true })}
      </span>
    </Tooltip>
  )
}

/** Shows server refusals that the user should understand at once: action limits (429) and permission errors (403). */
export function notifyFriendly(err: unknown): void {
  if (err instanceof ApiError && (err.status === 429 || err.status === 403)) {
    toast.error(err.message, { duration: 9000 })
  }
}

/** Action-limit and permission refusals become a toast with the server's own wording. Everything else stays inline. */
export function reportError(err: unknown): void {
  notifyFriendly(err)
  if (!(err instanceof ApiError && (err.status === 429 || err.status === 403))) toast.error(errorMessage(err))
}

export const MIN_REASON = 3

/**
 * Asks for a reason. `required` enforces the minimum length (re-asks with a hint). Resolves to the trimmed reason,
 * or null when the admin cancels.
 */
export async function askReason(opts: { title: string; confirmLabel: string; required: boolean }): Promise<string | null> {
  let initial = ''
  for (;;) {
    const value = await promptDialog({
      title: opts.title,
      label: opts.required ? `Reason (at least ${MIN_REASON} characters, kept in the audit log)` : 'Reason (optional, kept in the audit log)',
      initial,
      placeholder: 'For example: repeated spam',
      confirmLabel: opts.confirmLabel,
    })
    if (value === null) return null
    const text = value.trim()
    if (!opts.required || text.length >= MIN_REASON) return text.slice(0, 300)
    toast.error(`Please give a reason of at least ${MIN_REASON} characters.`)
    initial = value
  }
}
// ---- end v4:CLIENT-ADMIN ----

export interface ConfirmOptions {
  title: string
  body?: string
  confirmLabel?: string
  danger?: boolean
}

/**
 * A button that asks first. `onConfirm` runs only after the user confirms in the UI-kit dialog.
 * Use it for every destructive one-click action in the console (clear key, demote, uphold, delete).
 */
export function ConfirmButton({
  confirm,
  onConfirm,
  disabled,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  confirm: ConfirmOptions
  onConfirm: () => void | Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (busy) return
    const confirmed = await confirmDialog({ danger: true, ...confirm })
    if (!confirmed) return
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" {...rest} disabled={disabled || busy} onClick={() => void run()}>
      {children}
    </button>
  )
}

export function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  return (
    <div className="admin-pager">
      <button type="button" className="btn small" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span className="muted-text">
        Page {page} of {pages} · {total} total
      </span>
      <button type="button" className="btn small" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </div>
  )
}

export type CsvValue = string | number | boolean | null | undefined | Date

function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return ''
  let text = value instanceof Date ? value.toISOString() : String(value)
  // Spreadsheet formula injection: neutralise text cells that would be read as a formula.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text
}

/** Builds CSV text. Columns default to the keys of the rows, in first-seen order. */
export function toCsv(rows: Record<string, CsvValue>[], columns?: string[]): string {
  const cols = columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))]
  const lines = [cols.map(csvCell).join(',')]
  for (const row of rows) lines.push(cols.map((c) => csvCell(row[c])).join(','))
  return lines.join('\r\n')
}

/** Downloads rows as a UTF-8 CSV file (with a BOM so spreadsheet apps read non-ASCII names correctly). */
export function downloadCsv(filename: string, rows: Record<string, CsvValue>[], columns?: string[]): void {
  const blob = new Blob(['﻿', toCsv(rows, columns)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

export interface Loader<T> {
  data: T | null
  error: string | null
  loading: boolean
  reload: () => void
}

/** Runs `load` whenever `deps` change (or reload is called); ignores stale responses. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[]): Loader<T> {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    loadRef.current()
      .then((d) => {
        if (cancelled) return
        setData(d)
        setError(null)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { data, error, loading, reload }
}

/** Keeps a short-lived success/error notice on screen. */
export function useNotice() {
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const ok = (text: string) => setNotice({ ok: true, text })
  // v4: 429 and 403 also raise a toast, so a refused action is not missed below the fold.
  const fail = (err: unknown) => {
    setNotice({ ok: false, text: errorMessage(err) })
    notifyFriendly(err)
  }
  return { notice, setNotice, ok, fail }
}

export function Notice({ notice }: { notice: { ok: boolean; text: string } | null }) {
  if (!notice) return null
  return (
    <div className={notice.ok ? 'notice-ok admin-notice' : 'form-error admin-notice'} role={notice.ok ? 'status' : 'alert'}>
      {notice.text}
    </div>
  )
}
