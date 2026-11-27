import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../../api'
import { confirmDialog, toast } from '../../../ui'
import { fmtDateTime, Pager, useLoader } from '../shared'
import { fmtBytes, nf } from '../analytics/charts'
import { Section } from '../analytics/parts'
import {
  KIND_LABEL, systemApi, type FileFilter, type FileKind, type FileSort, type PurgeKind, type PurgePreview, type StoredFile,
} from './types'

const FILTERS: { value: FileFilter; label: string }[] = [
  { value: 'all', label: 'All files' },
  ...(Object.keys(KIND_LABEL) as FileKind[]).map((k) => ({ value: k as FileFilter, label: KIND_LABEL[k] })),
  { value: 'unused', label: 'Unused (nothing refers to them)' },
]
const SORTS: { value: FileSort; label: string }[] = [
  { value: 'size', label: 'Largest first' },
  { value: 'date', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
]
const NOUN: Record<FileKind, string> = { photos: 'photo', voice: 'voice note', avatars: 'photo', groupPhotos: 'photo', emoji: 'image', other: 'file' }
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What a delete will remove, for the confirm step. */
export function deleteEffects(f: StoredFile): string[] {
  const noun = NOUN[f.kind]
  const out: string[] = []
  const r = f.refs
  if (r.messages === 1) out.push(`This removes the ${noun} from the message it was sent in. If the message has no text, it shows as deleted.`)
  else if (r.messages > 1) out.push(`This removes the ${noun} from the ${r.messages} messages it was sent or forwarded in. Messages with no text show as deleted.`)
  if (r.avatars) out.push(`It stops being the profile photo of ${plural(r.avatars, 'person', 'people')}.`)
  if (r.groupPhotos) out.push(`It stops being the photo of ${plural(r.groupPhotos, 'group')}.`)
  if (r.emoji) out.push(`The custom emoji that uses it is deleted.`)
  if (!out.length) out.push('Nothing uses this file, so it is only removed from storage.')
  out.push('This cannot be undone.')
  return out
}

function usedIn(r: StoredFile['refs']): string {
  const parts: string[] = []
  if (r.messages) parts.push(plural(r.messages, 'message'))
  if (r.avatars) parts.push(r.avatars === 1 ? 'profile photo' : `${r.avatars} profile photos`)
  if (r.groupPhotos) parts.push(r.groupPhotos === 1 ? 'group photo' : `${r.groupPhotos} group photos`)
  if (r.emoji) parts.push('custom emoji')
  return parts.join(', ')
}

function Thumb({ f }: { f: StoredFile }) {
  const [broken, setBroken] = useState(false)
  if (/^image\//.test(f.type) && !broken) {
    return <img className="sy-thumb" src={f.url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
  }
  const glyph = f.kind === 'voice' ? '♪' : f.type === 'application/pdf' ? 'PDF' : '…'
  return <span className="sy-thumb sy-thumb-none" aria-hidden="true">{glyph}</span>
}

/** Every stored file, filterable and sortable, 50 per page, with a per-row delete (delete_messages holders only). */
export function FilesSection({ canDelete, version, onChanged }: { canDelete: boolean; version: number; onChanged: () => void }) {
  const [kind, setKind] = useState<FileFilter>('all')
  const [sort, setSort] = useState<FileSort>('size')
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState<string | null>(null)
  const { data, error, loading } = useLoader(() => systemApi.files(kind, sort, page), [kind, sort, page, version])

  async function remove(f: StoredFile) {
    const ok = await confirmDialog({
      title: `Delete this ${NOUN[f.kind]}?`,
      body: (
        <div className="sy-confirm" data-testid="system-file-confirm">
          <p><code>{f.key}</code>{f.bytes != null ? ` · ${fmtBytes(f.bytes)}` : ''}</p>
          {deleteEffects(f).map((line) => <p key={line}>{line}</p>)}
        </div>
      ),
      confirmLabel: 'Delete file',
      danger: true,
    })
    if (!ok) return
    setBusy(f.key)
    try {
      const r = await systemApi.deleteFile(f.key)
      toast.success(r.refsCleared ? `File deleted · ${plural(r.refsCleared, 'reference')} cleared` : 'File deleted', { testid: 'system-file-deleted' })
      onChanged()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const note = data && !data.measured
    ? 'Files are kept in object storage, which is not listed here. This list shows the files that messages, profiles, groups and emoji refer to; sizes are unknown.'
    : undefined
  return (
    <Section title="Files" note={note}>
      <div className="sy-toolbar">
        <label className="sy-field">
          <span>Show</span>
          <select className="input" value={kind} data-testid="system-files-kind" onChange={(e) => { setKind(e.target.value as FileFilter); setPage(1) }}>
            {FILTERS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className="sy-field">
          <span>Sort</span>
          <select className="input" value={sort} data-testid="system-files-sort" onChange={(e) => { setSort(e.target.value as FileSort); setPage(1) }}>
            {SORTS.map((o) => <option key={o.value} value={o.value} disabled={o.value === 'size' && data?.measured === false}>{o.label}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!data ? (!error && <div className="an-skel" aria-busy="true" aria-label="Loading files" />) : data.files.length === 0 ? (
        <p className="an-empty" data-testid="system-files-empty">{kind === 'all' ? 'No files stored yet.' : 'No files match this filter.'}</p>
      ) : (
        <>
          <div className="an-table-wrap" aria-busy={loading}>
            <table className="admin-table an-table sy-files" data-testid="system-files">
              <thead>
                <tr>
                  <th><span className="sr-only">Preview</span></th><th>File</th><th className="num">Size</th><th>Uploaded by</th><th>Date</th>
                  {canDelete && <th><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {data.files.map((f) => {
                  const used = usedIn(f.refs)
                  return (
                    <tr key={f.key} data-testid="system-file-row" data-key={f.key}>
                      <td className="sy-thumb-cell"><Thumb f={f} /></td>
                      <td className="sy-file-cell">
                        <code className="sy-file" title={`${f.key} · ${f.type}`}>{f.key}</code>
                        <span className="sy-file-meta">
                          {KIND_LABEL[f.kind]} · {used ? <>in {used}</> : <span className="sy-unused">unused</span>}
                        </span>
                      </td>
                      <td className="num nowrap">{f.bytes == null ? <span className="an-dim">unknown</span> : fmtBytes(f.bytes)}</td>
                      <td>{f.uploaderName ?? <span className="an-dim">unknown</span>}</td>
                      <td className="nowrap">{f.createdAt ? fmtDateTime(f.createdAt) : '—'}</td>
                      {canDelete && (
                        <td className="sy-actions">
                          <button type="button" className="btn small danger" disabled={busy !== null} data-testid="system-file-delete"
                            aria-label={`Delete ${f.key}`} onClick={() => void remove(f)}>
                            {busy === f.key ? 'Deleting…' : 'Delete'}
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {data.pages > 1 && <Pager page={data.page} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
          {data.pages <= 1 && <p className="an-dim sy-count">{plural(data.total, 'file')}</p>}
        </>
      )}
    </Section>
  )
}

const PURGE_KINDS: { value: PurgeKind; label: string; hint: string }[] = [
  { value: 'photos', label: 'Photos', hint: 'sent in messages' },
  { value: 'voice', label: 'Voice notes', hint: '' },
  { value: 'other', label: 'Other files', hint: 'documents, video…' },
  { value: 'unused', label: 'Unused files', hint: 'nothing refers to them, any kind' },
]
const AGES = [7, 30, 90, 180, 365]

type Run = { removed: number; bytes: number; target: number; cancelled: boolean; done: boolean }

/** Age/kind purge: preview (dry run), destructive confirm, then batches of 25 until done or cancelled. */
export function CleanUpSection({ measured, version, onChanged }: { measured: boolean; version: number; onChanged: () => void }) {
  const [kinds, setKinds] = useState<PurgeKind[]>(['unused'])
  const [age, setAge] = useState<string>('90')
  const [custom, setCustom] = useState('60')
  const [preview, setPreview] = useState<PurgePreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [run, setRun] = useState<Run | null>(null)
  const cancelRef = useRef(false)

  const days = age === 'custom' ? Number(custom) : Number(age)
  const daysOk = Number.isInteger(days) && days >= 1 && days <= 3650
  const running = !!run && !run.done
  // Any change to the choice (or to the files) makes an old preview stale.
  useEffect(() => { setPreview(null) }, [kinds, days, version])

  const toggle = (k: PurgeKind) => setKinds((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]))

  async function doPreview() {
    setPreviewing(true)
    try {
      setPreview(await systemApi.purgePreview(kinds, days))
      setRun(null)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPreviewing(false)
    }
  }

  async function doPurge() {
    if (!preview || !preview.count) return
    const ok = await confirmDialog({
      title: `Delete ${plural(preview.count, 'file')}?`,
      body: (
        <div className="sy-confirm">
          <p>This permanently deletes {plural(preview.count, 'file')} ({fmtBytes(preview.bytes)}) older than {plural(days, 'day')}.</p>
          <p>Photos, voice notes and files disappear from the messages they were sent in; messages with no text left show as deleted. Avatars, group photos and custom emoji are kept unless they are unused.</p>
          <p>This cannot be undone.</p>
        </div>
      ),
      confirmLabel: `Delete ${plural(preview.count, 'file')}`,
      danger: true,
    })
    if (!ok) return
    cancelRef.current = false
    let state: Run = { removed: 0, bytes: 0, target: preview.count, cancelled: false, done: false }
    setRun(state)
    try {
      for (let guard = 0; guard < 10_000; guard++) {
        const r = await systemApi.purge(kinds, days)
        state = { ...state, removed: state.removed + r.removed, bytes: state.bytes + r.bytes }
        setRun(state)
        if (!r.more || r.removed === 0) break
        if (cancelRef.current) { state = { ...state, cancelled: true }; break }
      }
      state = { ...state, done: true }
      setRun(state)
      if (state.cancelled) toast.success(`Clean-up stopped · ${plural(state.removed, 'file')} deleted (${fmtBytes(state.bytes)})`)
      else toast.success(`Clean-up done · ${plural(state.removed, 'file')} deleted (${fmtBytes(state.bytes)})`, { testid: 'system-purge-done' })
    } catch (err) {
      setRun({ ...state, done: true })
      toast.error(errorMessage(err))
    } finally {
      setPreview(null)
      onChanged()
    }
  }

  const pct = run ? Math.min(100, Math.round((run.removed / Math.max(1, run.target)) * 100)) : 0
  return (
    <Section title="Clean up" note="Delete old files in bulk. Avatars, group photos and custom emoji are never removed by age, only when unused is ticked and nothing refers to them.">
      <div className="sy-cleanup" data-testid="system-cleanup">
        {!measured && (
          <p className="sy-callout" role="note" data-testid="system-cleanup-unavailable">
            Clean-up needs a list of stored files, and files here are kept in an object storage bucket that is not listed (listing it would cost operations).
            You can still delete files one by one above.
          </p>
        )}
        <fieldset className="sy-kinds-pick" disabled={!measured || running}>
          <legend>What to delete</legend>
          {PURGE_KINDS.map((k) => (
            <label key={k.value} className="sy-check">
              <input type="checkbox" checked={kinds.includes(k.value)} onChange={() => toggle(k.value)} data-testid={`system-purge-kind-${k.value}`} />
              <span>{k.label}{k.hint && <span className="an-dim"> · {k.hint}</span>}</span>
            </label>
          ))}
        </fieldset>
        <div className="sy-toolbar">
          <label className="sy-field">
            <span>Older than</span>
            <select className="input" value={age} disabled={!measured || running} data-testid="system-purge-age" onChange={(e) => setAge(e.target.value)}>
              {AGES.map((d) => <option key={d} value={String(d)}>{d} days</option>)}
              <option value="custom">Custom…</option>
            </select>
          </label>
          {age === 'custom' && (
            <label className="sy-field">
              <span>Days</span>
              <input className="input sy-days" type="number" min={1} max={3650} step={1} value={custom} disabled={!measured || running}
                aria-invalid={!daysOk} data-testid="system-purge-days" onChange={(e) => setCustom(e.target.value)} />
            </label>
          )}
          <button type="button" className="btn" data-testid="system-purge-preview" disabled={!measured || running || previewing || !kinds.length || !daysOk}
            onClick={() => void doPreview()}>
            {previewing ? 'Checking…' : 'Preview'}
          </button>
        </div>
        {!daysOk && age === 'custom' && <p className="form-error" role="alert">Enter a whole number of days from 1 to 3650.</p>}

        {preview && !running && (
          <div className="sy-preview" role="status" data-testid="system-purge-preview-result">
            {preview.count === 0 ? <p>Nothing to delete with these choices.</p> : (
              <>
                <p><strong>This will delete {plural(preview.count, 'file')} ({fmtBytes(preview.bytes)}).</strong></p>
                <button type="button" className="btn primary danger" data-testid="system-purge-run" onClick={() => void doPurge()}>
                  Delete {plural(preview.count, 'file')}
                </button>
              </>
            )}
          </div>
        )}

        {run && (
          <div className="sy-progress" data-testid="system-purge-progress">
            <div className="sy-track" role="progressbar" aria-label="Clean-up progress" aria-valuemin={0} aria-valuemax={run.target} aria-valuenow={run.removed}
              aria-valuetext={`${run.removed} of ${run.target} files deleted`}>
              <span className="sy-fill" style={{ width: `${pct}%` }} />
            </div>
            <p className="sy-progress-text" aria-live="polite">
              {run.done
                ? `${run.cancelled ? 'Stopped' : 'Done'}: ${plural(run.removed, 'file')} deleted (${fmtBytes(run.bytes)}).`
                : `Deleting… ${nf(run.removed)} of ${nf(run.target)} (${fmtBytes(run.bytes)})`}
            </p>
            {running && (
              <button type="button" className="btn" data-testid="system-purge-cancel" onClick={() => { cancelRef.current = true; setRun((r) => (r ? { ...r } : r)) }}>
                {cancelRef.current ? 'Stopping…' : 'Cancel'}
              </button>
            )}
          </div>
        )}
      </div>
    </Section>
  )
}
