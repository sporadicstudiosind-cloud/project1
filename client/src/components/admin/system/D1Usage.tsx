import { useEffect, useState } from 'react'
import { req, errorMessage } from '../../../api'
import { nf, Tile } from '../analytics/charts'
import { Section } from '../analytics/parts'

interface D1Usage {
  configured: boolean
  nodeServer?: boolean
  error?: string
  readLimit: number
  writeLimit: number
  resetsAt?: number
  rowsRead?: number
  rowsWritten?: number
  fetchedAt?: number
}

const pct = (n: number, of: number) => Math.min(100, Math.round((n / of) * 100))
const until = (t: number) => {
  const m = Math.max(0, Math.round((t - Date.now()) / 60000))
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

function Bar({ label, used, limit }: { label: string; used: number; limit: number }) {
  const p = pct(used, limit)
  const tone = p >= 90 ? 'var(--danger, #e5484d)' : p >= 70 ? 'var(--warning, #f5a524)' : 'var(--accent-solid)'
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
        <span>{label}</span>
        <span>{nf(used)} / {nf(limit)} ({p}%)</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}
        style={{ height: 8, borderRadius: 999, background: 'var(--surface-inset)', overflow: 'hidden' }}>
        <div style={{ width: `${p}%`, height: '100%', background: tone }} />
      </div>
    </div>
  )
}

/** Today's D1 rows read/written against the free-tier daily limits (from Cloudflare analytics; no D1 cost). */
export function D1UsageCard() {
  const [u, setU] = useState<D1Usage | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => req<D1Usage>('GET', '/admin/system/d1-usage').then(setU, (e) => setErr(errorMessage(e)))
  useEffect(() => { void load() }, [])

  const saveToken = async () => {
    setBusy(true)
    try {
      await req('PATCH', '/admin/settings', { cf_analytics_token: token.trim() })
      setToken('')
      await load()
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (!u) return err ? <div className="form-error" role="alert">{err}</div> : null
  if (u.nodeServer) return null
  return (
    <Section title="Database usage today" note="Cloudflare's free plan: 5M rows read and 100k rows written per day. Updates every 5 minutes.">
      {err && <div className="form-error" role="alert">{err}</div>}
      {u.error && <div className="form-error" role="alert">Couldn't read usage: {u.error}</div>}
      {u.configured && u.rowsRead !== undefined ? (
        <div style={{ display: 'grid', gap: 12 }} data-testid="d1-usage">
          <Bar label="Rows read" used={u.rowsRead} limit={u.readLimit} />
          <Bar label="Rows written" used={u.rowsWritten ?? 0} limit={u.writeLimit} />
          <div className="an-tiles">
            {u.resetsAt && <Tile label="Resets in" value={until(u.resetsAt)} sub="midnight UTC" />}
          </div>
        </div>
      ) : !u.configured ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <p className="an-note">
            Add a Cloudflare API token with <b>Account Analytics: Read</b> permission (Cloudflare dashboard → My Profile → API Tokens →
            Create Token → Custom). It's stored write-only and never shown again.
          </p>
          <div className="key-row">
            <input className="input" type="password" autoComplete="off" spellCheck={false} placeholder="Cloudflare analytics token"
              value={token} onChange={(e) => setToken(e.target.value)} data-testid="d1-token-input" />
            <button type="button" className="btn small" disabled={busy || !token.trim()} onClick={() => void saveToken()}>Save token</button>
          </div>
        </div>
      ) : null}
    </Section>
  )
}
