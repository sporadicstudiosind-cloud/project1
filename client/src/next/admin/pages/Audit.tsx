import { useEffect, useState } from 'react'
import { Button, Input } from '../../../ds'
import { adminUx2Api } from '../../../adminApi'
import { errorMessage } from '../../../api'
import { can } from '../../../components/admin/access'
import { auditSentence } from '../../../components/admin/ux2/auditFormat'
import type { AuditEntry, Me } from '../../../types'
import { isMissing, xApi, type AuditFilter, type XAuditEntry } from '../api'
import { Chip, Problem, fmtTime, useConfirm, useRun } from '../kit'

const norm = (e: AuditEntry): XAuditEntry => ({
  id: e.id, createdAt: e.createdAt, actor: e.admin, action: e.action, target: e.target ?? null,
  reason: typeof e.details?.reason === 'string' ? (e.details.reason as string) : null, details: e.details,
})
const sentence = (e: XAuditEntry) => auditSentence({ ...e, admin: e.actor ?? e.admin ?? null, details: { ...(e.details ?? {}) } } as unknown as AuditEntry)
const human = (a: string) => a.replace(/[._:-]+/g, ' ')
/** The extra facts an entry carries (duration, old → new value, counts...), minus the reason which is shown already. */
const detailText = (d: unknown): string => {
  if (!d || typeof d !== 'object') return ''
  const show = (v: unknown): string => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80))
  return Object.entries(d as Record<string, unknown>).filter(([k, v]) => !['reason', 'sid', 'kind', 'minutes', 'on'].includes(k) && v !== '' && v != null)
    .slice(0, 6).map(([k, v]) => `${k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()}: ${show(v)}`).join(', ')
}

export function AuditPage({ me }: { me: Me }) {
  const [f, setF] = useState<AuditFilter>({})
  const [applied, setApplied] = useState<AuditFilter>({})
  const [entries, setEntries] = useState<XAuditEntry[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [legacy, setLegacy] = useState(false)
  const [page, setPage] = useState(1)
  const [more, setMore] = useState(false)
  const { ask, node } = useConfirm()
  const { run, busy } = useRun()

  const load = async (append: boolean, cursor?: string | null, pg = 1) => {
    setLoading(true)
    try {
      if (!legacy) {
        const r = await xApi.audit({ ...applied, cursor })
        setEntries((cur) => (append ? [...cur, ...r.entries] : r.entries))
        setNext(r.next ?? r.cursor ?? null)
      } else {
        const r = await adminUx2Api.auditQuery({ action: applied.action, from: applied.from, to: applied.to, page: pg })
        const rows = r.entries.map(norm)
        setEntries((cur) => (append ? [...cur, ...rows] : rows))
        setMore(pg * 50 < r.total)
      }
      setError(null)
    } catch (e) {
      if (!legacy && isMissing(e)) { setLegacy(true) } else setError(errorMessage(e))
    } finally { setLoading(false) }
  }
  useEffect(() => { setPage(1); void load(false, null, 1) }, [applied, legacy]) // eslint-disable-line react-hooks/exhaustive-deps

  const undo = async (e: XAuditEntry) => {
    const a = await ask({ title: 'Undo this action?', body: `This reverses "${human(e.action)}"${e.target?.label ? ` on ${e.target.label}` : ''}. The undo is written to the audit log too.`, confirmLabel: 'Undo it', danger: true })
    if (!a) return
    const r = await run(() => xApi.undo(e.id), 'Undone')
    if (r !== undefined) setEntries((cur) => cur.map((x) => (x.id === e.id ? { ...x, undone: true } : x)))
  }
  const exportCsv = () => run(() => adminUx2Api.downloadCsv(adminUx2Api.auditCsvPath({ action: applied.action, from: applied.from, to: applied.to }), 'audit.csv'))

  return (
    <div className="adm-stack">
      {node}
      <details className="adm-filter" open={Object.values(applied).some(Boolean)}>
        <summary>Filter the log</summary>
      <form className="adm-form" onSubmit={(e) => { e.preventDefault(); setApplied({ ...f }) }}>
        <Input label="Who (name)" value={f.actor ?? ''} onChange={(e) => setF({ ...f, actor: e.target.value })} disabled={legacy} />
        <Input label="What (action)" value={f.action ?? ''} onChange={(e) => setF({ ...f, action: e.target.value })} placeholder="e.g. ban" data-testid="admin-audit-action" />
        <Input label="From" type="date" value={f.from ?? ''} onChange={(e) => setF({ ...f, from: e.target.value })} />
        <Input label="To" type="date" value={f.to ?? ''} onChange={(e) => setF({ ...f, to: e.target.value })} />
        <Button type="submit">Filter</Button>
        <Button variant="secondary" onClick={() => { setF({}); setApplied({}) }}>Clear</Button>
        {can(me, 'export_data') && <Button variant="secondary" data-testid="admin-audit-csv" onClick={() => void exportCsv()}>Download CSV</Button>}
      </form>
      </details>
      {legacy && <p className="adm-sub">Undo isn't available on this server yet, so this is the plain log.</p>}
      {error && <Problem message={error} onRetry={() => void load(false, null, 1)} />}
      <div className="adm-list" data-testid="admin-audit-list">
        {entries.map((e) => (
          <div key={e.id} className="adm-item" data-testid="admin-audit-row">
            <div className="adm-item-main">
              <strong>{sentence(e)} {e.undone && <Chip>Undone</Chip>}</strong>
              <span className="adm-sub">{fmtTime(e.at ?? e.createdAt)}{e.reason && !['user.ban', 'conversation.delete', 'conversation.member_remove'].includes(e.action) ? `, "${e.reason}"` : ''}</span>
              {detailText(e.details) && <div className="adm-sub">{detailText(e.details)}</div>}
            </div>
            {can(me, 'undo_audit') && e.reversible && !e.undone && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void undo(e)}>Undo</Button>}
          </div>
        ))}
        {!loading && entries.length === 0 && !error && <div className="adm-item"><span className="adm-sub">Nothing matches.</span></div>}
      </div>
      {loading && <p className="adm-sub">Loading...</p>}
      {!loading && (next || more) && <div className="adm-row" style={{ justifyContent: 'center' }}><Button variant="secondary" onClick={() => { const p = page + 1; setPage(p); void load(true, next, p) }}>Load more</Button></div>}
    </div>
  )
}
