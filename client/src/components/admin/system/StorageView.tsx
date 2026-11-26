import { Icon } from '../../Icon'
import { fmtDateTime, useLoader } from '../shared'
import { fmtBytes, nf, Tile } from '../analytics/charts'
import { Section } from '../analytics/parts'
import { systemApi, type FileKind, type StorageInfo } from './types'

const KIND_LABEL: Record<FileKind, string> = {
  photos: 'Photos', voice: 'Voice notes', avatars: 'Avatars', groupPhotos: 'Group photos', emoji: 'Custom emoji', other: 'Other files',
}
const DRIVER_LABEL: Record<StorageInfo['driver'], string> = { d1: 'D1 database', r2: 'R2 bucket', s3: 'S3-compatible bucket', disk: 'Local disk' }

type Level = 'ok' | 'warn' | 'crit'
export const levelOf = (percent: number): Level => (percent >= 90 ? 'crit' : percent >= 70 ? 'warn' : 'ok')

/** Database usage against the 500 MB per-database cap. State is shown with an icon and a text label, never colour alone. */
export function DbMeter({ db }: { db: StorageInfo['database'] }) {
  const level = levelOf(db.percent)
  const label = level === 'crit' ? 'Critical: above 90% of the limit' : level === 'warn' ? 'Warning: above 70% of the limit' : 'Healthy: below 70% of the limit'
  return (
    <div className={`sy-meter is-${level}`} data-testid="system-db-meter" data-level={level}>
      <div className="sy-meter-top">
        <span className="sy-meter-big">{fmtBytes(db.sizeBytes)}</span>
        <span className="sy-meter-of">of {fmtBytes(db.limitBytes)} · {db.percent.toFixed(db.percent < 10 ? 2 : 1)}%</span>
      </div>
      <div className="sy-track" role="meter" aria-label="Database size" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, db.percent)} aria-valuetext={`${db.percent}% of ${fmtBytes(db.limitBytes)}. ${label}`}>
        <span className="sy-fill" style={{ width: `${Math.max(db.percent > 0 ? 0.5 : 0, Math.min(100, db.percent))}%` }} />
        <i className="sy-tick" style={{ left: '70%' }} aria-hidden="true" />
        <i className="sy-tick" style={{ left: '90%' }} aria-hidden="true" />
      </div>
      <p className="sy-meter-state" data-testid="system-db-state"><Icon name={level === 'ok' ? 'check' : 'alert'} size={16} /> {label}</p>
    </div>
  )
}

function KindBars({ files }: { files: StorageInfo['files'] }) {
  const kinds = (Object.keys(KIND_LABEL) as FileKind[]).map((k) => ({ k, ...files.byKind[k] }))
  const max = Math.max(1, ...kinds.map((x) => x.bytes))
  return (
    <>
      <div className="an-hbars sy-kinds" aria-hidden="true">
        {kinds.map((x) => (
          <div key={x.k} className="an-hrow">
            <span className="an-hlabel">{KIND_LABEL[x.k]}</span>
            <span className="an-htrack"><span className="an-hfill" style={{ width: `${(x.bytes / max) * 100}%` }} /></span>
            <span className="an-hval">{fmtBytes(x.bytes)} <span className="an-dim">· {nf(x.count)}</span></span>
          </div>
        ))}
      </div>
      <table className="sr-only">
        <caption>Files by kind</caption>
        <thead><tr><th>Kind</th><th>Files</th><th>Size</th></tr></thead>
        <tbody>{kinds.map((x) => <tr key={x.k}><td>{KIND_LABEL[x.k]}</td><td>{x.count}</td><td>{fmtBytes(x.bytes)}</td></tr>)}</tbody>
      </table>
    </>
  )
}

export function StorageView() {
  const { data: s, error, loading, reload } = useLoader(systemApi.storage, [])
  if (!s) return error ? <div className="form-error" role="alert">{error}</div> : <div className="an-skel" aria-busy="true" aria-label="Loading storage" />
  const rows = [...s.tables].sort((a, b) => b.rows - a.rows)
  return (
    <div className="an-view" data-testid="system-storage">
      <div className="an-bar-row">
        <p className="an-note">Database size is what the host reports right now. Files are stored in: {DRIVER_LABEL[s.driver]}.</p>
        <button type="button" className="btn" onClick={reload} disabled={loading} data-testid="system-storage-refresh">{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      <Section title="Database">
        <DbMeter db={s.database} />
      </Section>

      <div className="an-two">
        <Section title="Rows per table">
          <div className="an-table-wrap an-scroll">
            <table className="admin-table an-table" data-testid="system-tables">
              <thead><tr><th>Table</th><th className="num">Rows</th></tr></thead>
              <tbody>{rows.map((t) => <tr key={t.name}><td><code>{t.name}</code></td><td className="num">{nf(t.rows)}</td></tr>)}</tbody>
            </table>
          </div>
        </Section>

        <Section title="Files by kind" note={s.files.measured ? undefined : 'Files are kept in object storage and are not counted here (listing a bucket would cost operations).'}>
          {s.files.measured && (
            <>
              <div className="an-tiles an-tiles-sm">
                <Tile label="Files" value={s.files.count} />
                <Tile label="Total size" value={fmtBytes(s.files.bytes)} />
                <Tile label="Voice auto-delete" value={s.retention.voiceRetentionHours > 0 ? `${s.retention.voiceRetentionHours} h` : 'Off'} />
              </div>
              <KindBars files={s.files} />
            </>
          )}
        </Section>
      </div>

      {s.files.measured && (
        <Section title="Largest files">
          {s.files.largest.length === 0 ? <p className="an-empty">No files stored yet.</p> : (
            <div className="an-table-wrap">
              <table className="admin-table an-table" data-testid="system-largest">
                <thead><tr><th>File</th><th>Kind</th><th className="num">Size</th><th>Uploaded by</th><th>Created</th></tr></thead>
                <tbody>
                  {s.files.largest.map((f) => (
                    <tr key={f.id}>
                      <td className="sy-file"><code title={f.type}>{f.name}</code></td>
                      <td>{KIND_LABEL[f.kind]}</td>
                      <td className="num">{fmtBytes(f.bytes)}</td>
                      <td>{f.uploaderName ?? <span className="an-dim">unknown</span>}</td>
                      <td className="nowrap">{f.createdAt ? fmtDateTime(f.createdAt) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}
    </div>
  )
}
