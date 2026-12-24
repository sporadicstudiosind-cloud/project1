import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Dialog, Input, TextArea, useToast } from '../../ds'
import { ApiError, errorMessage } from '../../api'
import { isMissing } from './api'

/** Loads data once (and on `reload`). A missing endpoint becomes `missing`, any other failure `error`. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], enabled = true) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [loading, setLoading] = useState(enabled)
  const seq = useRef(0)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const mine = ++seq.current
    setLoading(true)
    fn()
      .then((d) => { if (mine === seq.current) { setData(d); setError(null); setMissing(false) } })
      .catch((e) => { if (mine === seq.current) { if (isMissing(e)) setMissing(true); else setError(errorMessage(e)) } })
      .finally(() => { if (mine === seq.current) setLoading(false) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, enabled])
  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { data, error, missing, loading, reload, setData }
}

export function NotAvailable({ what }: { what?: string }) {
  return (
    <div className="adm-empty" role="status" data-testid="adm-not-available">
      <strong>Not available yet</strong>
      <span>{what ? `${what} isn't switched on for this server yet.` : "This isn't switched on for this server yet."}</span>
    </div>
  )
}

export function Problem({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="adm-problem" role="alert">
      <span>{message}</span>
      {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
    </div>
  )
}

export function Card({ title, hint, actions, children, className }: { title?: ReactNode; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`adm-card ${className ?? ''}`}>
      {(title || actions) && (
        <header className="adm-card-head">
          <div>
            {title && <h3>{title}</h3>}
            {hint && <p className="adm-hint">{hint}</p>}
          </div>
          {actions && <div className="adm-card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

export function Chip({ tone = 'neutral', children }: { tone?: 'neutral' | 'danger' | 'warn' | 'success' | 'accent'; children: ReactNode }) {
  return <span className={`adm-chip adm-chip--${tone}`}>{children}</span>
}

export const fmtTime = (ms: number | null | undefined): string => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '-')
export function ago(ms: number | null | undefined): string {
  if (!ms) return '-'
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}
export const num = (n: number | null | undefined): string => (n ?? 0).toLocaleString()

interface AskOptions { title: string; body?: ReactNode; confirmLabel: string; danger?: boolean; reason?: 'none' | 'optional' | 'required' }
interface Pending extends AskOptions { resolve: (v: { reason: string } | null) => void }

/**
 * Promise-based confirmation with plain wording. `ask()` resolves `{reason}` when confirmed, null when cancelled.
 * Render `node` once in the page.
 */
export function useConfirm() {
  const [pending, setPending] = useState<Pending | null>(null)
  const [reason, setReason] = useState('')
  const ask = useCallback((o: AskOptions) => new Promise<{ reason: string } | null>((resolve) => { setReason(''); setPending({ ...o, resolve }) }), [])
  const finish = (v: { reason: string } | null) => { pending?.resolve(v); setPending(null) }
  const needs = pending?.reason === 'required'
  const node = (
    <Dialog
      open={!!pending}
      onClose={() => finish(null)}
      title={pending?.title ?? ''}
      actions={
        <>
          <Button variant="secondary" onClick={() => finish(null)}>Cancel</Button>
          <Button variant={pending?.danger ? 'danger' : 'primary'} disabled={needs && reason.trim().length < 3} data-testid="adm-confirm" onClick={() => finish({ reason: reason.trim() })}>
            {pending?.confirmLabel}
          </Button>
        </>
      }
    >
      {pending?.body && <p className="adm-dialog-body">{pending.body}</p>}
      {pending && pending.reason && pending.reason !== 'none' && (
        <TextArea label={needs ? 'Reason (required, kept in the audit log)' : 'Reason (optional)'} rows={2} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      )}
    </Dialog>
  )
  return { ask, node }
}

export function useRun() {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, okMsg?: string): Promise<T | undefined> => {
      setBusy(true)
      try {
        const r = await fn()
        if (okMsg) toast(okMsg, { tone: 'success' })
        return r
      } catch (e) {
        const waiting = e instanceof ApiError && !!(e.data as { pending?: boolean } | null)?.pending // the owner decides first
        toast(isMissing(e) ? 'Not available yet' : errorMessage(e), { tone: waiting ? 'success' : isMissing(e) ? 'warn' : 'danger' })
        return undefined
      } finally {
        setBusy(false)
      }
    },
    [toast],
  )
  return { run, busy }
}

export { Input }
