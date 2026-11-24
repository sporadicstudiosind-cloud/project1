import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { adminApi, type BlocklistAction, type BlocklistEntry, type BlocklistMatch, type BlocklistSeverity } from '../../adminApi'
import { errorMessage } from '../../api'
import { confirmDialog, EmptyState, Skeleton, toast } from '../../ui'
import { Notice, SeverityChip, useLoader, useNotice } from './shared'
import {
  BLOCKLIST_MAX_ENTRIES,
  BLOCKLIST_MAX_PATTERN,
  exportLines,
  highlightSegments,
  makeEntryId,
  parseImport,
  validateEntry,
  type EntryInput,
} from './feat/blocklist'
import { copyText } from './feat/clipboard'
import './feat/feat.css'

const SEVERITIES: { value: BlocklistSeverity; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]

const EMPTY_FORM: EntryInput = { pattern: '', isRegex: false, action: 'flag', severity: 'medium' }

function sameList(a: BlocklistEntry[], b: BlocklistEntry[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function BlocklistTab() {
  const settings = useLoader(() => adminApi.settingsV3(), [])
  const [saved, setSaved] = useState<BlocklistEntry[] | null>(null)
  const [draft, setDraft] = useState<BlocklistEntry[]>([])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!settings.data) return
    const list = settings.data.blocklist ?? []
    setSaved(list)
    setDraft(list)
  }, [settings.data])

  const dirty = saved !== null && !sameList(saved, draft)

  if (settings.error) return <div className="form-error">{settings.error}</div>
  if (!settings.data || saved === null) return <Skeleton w="100%" h={240} radius={12} />

  const save = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      const res = await adminApi.saveBlocklist(draft)
      const list = res?.blocklist ?? draft
      setSaved(list)
      setDraft(list)
      toast.success('Blocklist saved. New messages are checked against it.')
    } catch (err) {
      const msg = errorMessage(err)
      setSaveError(msg)
      toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  const discard = async () => {
    const ok = await confirmDialog({
      title: 'Discard unsaved changes?',
      body: 'The list goes back to the last saved version.',
      confirmLabel: 'Discard',
      danger: true,
    })
    if (ok) {
      setDraft(saved)
      setSaveError(null)
    }
  }

  return (
    <div className="admin-dashboard" data-testid="admin-blocklist">
      <HowItWorks />

      <section className="admin-panel" aria-labelledby="bl-list-heading">
        <div className="feat-toolbar-row">
          <h3 id="bl-list-heading" className="feat-section-title" style={{ margin: 0 }}>
            Blocked words and phrases
          </h3>
          <div className="feat-save-bar" style={{ border: 0, padding: 0 }}>
            <span className="muted-text" data-testid="admin-blocklist-count">
              {draft.length} of {BLOCKLIST_MAX_ENTRIES} entries
            </span>
            {dirty && <span className="feat-unsaved">Unsaved changes</span>}
            <div className="btn-row">
              <button type="button" className="btn small ghost" disabled={!dirty || saving} onClick={discard}>
                Discard
              </button>
              <button
                type="button"
                className="btn small primary"
                disabled={!dirty || saving}
                onClick={save}
                data-testid="admin-blocklist-save"
              >
                {saving ? 'Saving...' : 'Save blocklist'}
              </button>
            </div>
          </div>
        </div>
        {saveError && <div className="form-error admin-notice">{saveError}</div>}

        <AddForm draft={draft} onAdd={(entry) => setDraft((d) => [...d, entry])} />

        <EntryTable
          entries={draft}
          onUpdate={(entry) => setDraft((d) => d.map((e) => (e.id === entry.id ? entry : e)))}
          onDelete={(entry) => setDraft((d) => d.filter((e) => e.id !== entry.id))}
        />

        <ImportExport draft={draft} onImport={(entries) => setDraft((d) => [...d, ...entries])} />
      </section>

      <TestBox saved={saved} dirty={dirty} />
    </div>
  )
}

function HowItWorks() {
  return (
    <section className="admin-panel" aria-labelledby="bl-how-heading">
      <h3 id="bl-how-heading" className="feat-section-title" style={{ margin: 0 }}>
        Flag or block
      </h3>
      <div className="feat-howto">
        <div className="feat-howto-card">
          <h4>
            <span className="feat-action-chip flag">Flag</span> sends the message and asks a moderator
          </h4>
          The message is posted and stored. A flag is added to the review queue with the reason “Blocklist: pattern”, so
          a person decides whether to uphold or dismiss it. Use this for words that need judgement.
        </div>
        <div className="feat-howto-card">
          <h4>
            <span className="feat-action-chip block">Block</span> refuses the message
          </h4>
          The message is rejected before it is stored, and the sender sees “Your message contains a blocked word or
          phrase”. Nothing reaches the queue. Use this only for content that never belongs in the chat.
        </div>
        <div className="feat-howto-card">
          <h4>How matching works</h4>
          Plain words and phrases match whole words only, ignoring case. Regular expressions are tested
          case-insensitively and must compile. Changes apply to messages sent after you save.
        </div>
      </div>
    </section>
  )
}

function ActionSelect({ id, value, onChange }: { id: string; value: BlocklistAction; onChange: (a: BlocklistAction) => void }) {
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value as BlocklistAction)}>
      <option value="flag">Flag for review</option>
      <option value="block">Block</option>
    </select>
  )
}

function SeveritySelect({ id, value, onChange }: { id: string; value: BlocklistSeverity; onChange: (s: BlocklistSeverity) => void }) {
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value as BlocklistSeverity)}>
      {SEVERITIES.map((s) => (
        <option key={s.value} value={s.value}>
          {s.label}
        </option>
      ))}
    </select>
  )
}

function AddForm({ draft, onAdd }: { draft: BlocklistEntry[]; onAdd: (entry: BlocklistEntry) => void }) {
  const [form, setForm] = useState<EntryInput>(EMPTY_FORM)
  const [error, setError] = useState<string | null>(null)
  const patternRef = useRef<HTMLInputElement>(null)
  const uid = useId()
  const errId = `${uid}-err`

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (draft.length >= BLOCKLIST_MAX_ENTRIES) {
      setError(`The blocklist can hold at most ${BLOCKLIST_MAX_ENTRIES} entries.`)
      return
    }
    const err = validateEntry(form, draft)
    if (err) {
      setError(err)
      patternRef.current?.focus()
      return
    }
    onAdd({ id: makeEntryId(), pattern: form.pattern.trim(), isRegex: form.isRegex, action: form.action, severity: form.severity })
    setForm({ ...EMPTY_FORM, action: form.action, severity: form.severity })
    setError(null)
    patternRef.current?.focus()
  }

  return (
    <form className="inline-form feat-form-grid" style={{ marginTop: 12 }} onSubmit={submit} noValidate aria-label="Add a blocklist entry">
      <div className="field feat-pattern-field">
        <label htmlFor={`${uid}-pattern`}>Word, phrase or regular expression</label>
        <input
          id={`${uid}-pattern`}
          ref={patternRef}
          className="input feat-pattern"
          value={form.pattern}
          maxLength={BLOCKLIST_MAX_PATTERN}
          placeholder={form.isRegex ? 'e.g. colou?r' : 'e.g. free money'}
          aria-invalid={!!error}
          aria-describedby={error ? errId : undefined}
          onChange={(e) => {
            setForm({ ...form, pattern: e.target.value })
            setError(null)
          }}
        />
        <label className="feat-check">
          <input type="checkbox" checked={form.isRegex} onChange={(e) => setForm({ ...form, isRegex: e.target.checked })} />
          Regular expression
        </label>
      </div>
      <div className="field">
        <label htmlFor={`${uid}-action`}>Action</label>
        <ActionSelect id={`${uid}-action`} value={form.action} onChange={(action) => setForm({ ...form, action })} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-severity`}>Severity</label>
        <SeveritySelect id={`${uid}-severity`} value={form.severity} onChange={(severity) => setForm({ ...form, severity })} />
      </div>
      <div className="feat-form-actions" style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {error && (
          <div className="form-error" id={errId} role="alert">
            {error}
          </div>
        )}
        <div>
          <button type="submit" className="btn primary" data-testid="admin-blocklist-add">
            Add entry
          </button>
        </div>
      </div>
    </form>
  )
}

function EntryTable({
  entries,
  onUpdate,
  onDelete,
}: {
  entries: BlocklistEntry[]
  onUpdate: (entry: BlocklistEntry) => void
  onDelete: (entry: BlocklistEntry) => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)

  if (entries.length === 0) {
    return (
      <div style={{ marginTop: 12 }}>
        <EmptyState title="No blocked words yet" body="Add a word above, or import a list below." />
      </div>
    )
  }

  return (
    <div className="table-wrap feat-table-scroll" style={{ marginTop: 12 }}>
      <table className="admin-table" data-testid="admin-blocklist-table">
        <thead>
          <tr>
            <th scope="col">Pattern</th>
            <th scope="col" className="feat-hide-sm">
              Type
            </th>
            <th scope="col">Action</th>
            <th scope="col">Severity</th>
            <th scope="col">
              <span className="sr-only">Row actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) =>
            editingId === entry.id ? (
              <EditRow
                key={entry.id}
                entry={entry}
                others={entries.filter((e) => e.id !== entry.id)}
                onCancel={() => setEditingId(null)}
                onSave={(updated) => {
                  onUpdate(updated)
                  setEditingId(null)
                }}
              />
            ) : (
              <tr key={entry.id} data-testid="admin-blocklist-row">
                <td className="feat-pattern">
                  {entry.isRegex ? <code>/{entry.pattern}/</code> : entry.pattern}
                </td>
                <td className="feat-hide-sm">{entry.isRegex ? 'Regular expression' : 'Word or phrase'}</td>
                <td>
                  <span className={`feat-action-chip ${entry.action}`}>{entry.action === 'block' ? 'Block' : 'Flag'}</span>
                </td>
                <td>
                  <SeverityChip severity={entry.severity} />
                </td>
                <td>
                  <div className="feat-row-actions">
                    <button type="button" className="btn small ghost" onClick={() => setEditingId(entry.id)}>
                      Edit<span className="sr-only"> {entry.pattern}</span>
                    </button>
                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={async () => {
                        const ok = await confirmDialog({
                          title: 'Delete this entry?',
                          body: `“${entry.pattern}” is removed when you save the blocklist.`,
                          confirmLabel: 'Delete',
                          danger: true,
                        })
                        if (ok) onDelete(entry)
                      }}
                    >
                      Delete<span className="sr-only"> {entry.pattern}</span>
                    </button>
                  </div>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  )
}

function EditRow({
  entry,
  others,
  onSave,
  onCancel,
}: {
  entry: BlocklistEntry
  others: BlocklistEntry[]
  onSave: (entry: BlocklistEntry) => void
  onCancel: () => void
}) {
  const [form, setForm] = useState<EntryInput>({
    pattern: entry.pattern,
    isRegex: entry.isRegex,
    action: entry.action,
    severity: entry.severity,
  })
  const [error, setError] = useState<string | null>(null)
  const uid = useId()
  const firstRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    firstRef.current?.focus()
  }, [])

  const save = (e: FormEvent) => {
    e.preventDefault()
    const err = validateEntry(form, others)
    if (err) {
      setError(err)
      return
    }
    onSave({ ...entry, pattern: form.pattern.trim(), isRegex: form.isRegex, action: form.action, severity: form.severity })
  }

  return (
    <tr className="feat-row-editing" data-testid="admin-blocklist-edit-row">
      <td colSpan={5}>
        <form onSubmit={save} noValidate className="feat-form-grid" aria-label="Edit blocklist entry">
          <div className="field feat-pattern-field">
            <label htmlFor={`${uid}-pattern`}>Pattern</label>
            <input
              id={`${uid}-pattern`}
              ref={firstRef}
              className="input feat-pattern"
              value={form.pattern}
              maxLength={BLOCKLIST_MAX_PATTERN}
              aria-invalid={!!error}
              onChange={(e) => {
                setForm({ ...form, pattern: e.target.value })
                setError(null)
              }}
            />
            <label className="feat-check">
              <input type="checkbox" checked={form.isRegex} onChange={(e) => setForm({ ...form, isRegex: e.target.checked })} />
              Regular expression
            </label>
          </div>
          <div className="field">
            <label htmlFor={`${uid}-action`}>Action</label>
            <ActionSelect id={`${uid}-action`} value={form.action} onChange={(action) => setForm({ ...form, action })} />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-severity`}>Severity</label>
            <SeveritySelect id={`${uid}-severity`} value={form.severity} onChange={(severity) => setForm({ ...form, severity })} />
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="btn-row">
              <button type="submit" className="btn small primary">
                Save entry
              </button>
              <button type="button" className="btn small ghost" onClick={onCancel}>
                Cancel
              </button>
            </div>
          </div>
        </form>
      </td>
    </tr>
  )
}

function ImportExport({ draft, onImport }: { draft: BlocklistEntry[]; onImport: (entries: BlocklistEntry[]) => void }) {
  const [text, setText] = useState('')
  const [action, setAction] = useState<BlocklistAction>('flag')
  const [severity, setSeverity] = useState<BlocklistSeverity>('medium')
  const [showExport, setShowExport] = useState(false)
  const { notice, ok, setNotice } = useNotice()
  const [errors, setErrors] = useState<string[]>([])
  const uid = useId()
  const exported = useMemo(() => exportLines(draft), [draft])

  const runImport = () => {
    const result = parseImport(text, draft, { action, severity })
    if (result.entries.length > 0) onImport(result.entries)
    setErrors(result.errors)
    const parts = [`Imported ${result.entries.length} ${result.entries.length === 1 ? 'entry' : 'entries'}`]
    if (result.skipped) parts.push(`skipped ${result.skipped} already on the list`)
    if (result.errors.length) parts.push(`${result.errors.length} ${result.errors.length === 1 ? 'line needs' : 'lines need'} fixing`)
    ok(`${parts.join(', ')}.`)
    if (result.errors.length === 0) setText('')
    if (result.entries.length === 0 && result.errors.length === 0) setNotice({ ok: false, text: 'Nothing to import.' })
  }

  return (
    <details className="feat-import-export" style={{ marginTop: 14 }}>
      <summary>Import or export (one entry per line)</summary>
      <div className="feat-import" style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <p className="feat-explain">
          Paste one word, phrase or <code>/regular expression/</code> per line. Prefix a line with{' '}
          <code>action,severity,</code> to set its options, for example <code>block,high,slur</code>. Lines starting
          with # are ignored. Lines without a prefix use the defaults below.
        </p>
        <div className="feat-form-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }}>
          <div className="field">
            <label htmlFor={`${uid}-imp-action`}>Default action</label>
            <ActionSelect id={`${uid}-imp-action`} value={action} onChange={setAction} />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-imp-sev`}>Default severity</label>
            <SeveritySelect id={`${uid}-imp-sev`} value={severity} onChange={setSeverity} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${uid}-imp-text`}>Lines to import</label>
          <textarea id={`${uid}-imp-text`} className="input" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="btn-row">
          <button type="button" className="btn" disabled={!text.trim()} onClick={runImport}>
            Import lines
          </button>
        </div>
        <Notice notice={notice} />
        {errors.length > 0 && (
          <ul className="form-error" style={{ margin: 0, paddingLeft: 18 }}>
            {errors.slice(0, 20).map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}

        <div className="btn-row">
          <button type="button" className="btn ghost" aria-expanded={showExport} onClick={() => setShowExport((s) => !s)}>
            {showExport ? 'Hide export' : 'Show export'}
          </button>
        </div>
        {showExport && (
          <div className="feat-export" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label htmlFor={`${uid}-exp`}>Current list (includes unsaved changes)</label>
            <textarea id={`${uid}-exp`} className="input" readOnly rows={8} value={exported} />
            <div className="btn-row">
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  const done = await copyText(exported)
                  if (done) toast.success('Export copied')
                  else toast.error('Could not copy. Select the text and copy it by hand.')
                }}
              >
                Copy export
              </button>
            </div>
          </div>
        )}
      </div>
    </details>
  )
}

function TestBox({ saved, dirty }: { saved: BlocklistEntry[]; dirty: boolean }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ text: string; matches: BlocklistMatch[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const uid = useId()

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await adminApi.blocklistTest(text)
      setResult({ text, matches: res.matches ?? [] })
    } catch (err) {
      setError(errorMessage(err))
      setResult(null)
    } finally {
      setBusy(false)
    }
  }

  const hitIds = new Set(result?.matches.map((m) => m.id) ?? [])
  const hitEntries = saved.filter((e) => hitIds.has(e.id))
  const segments = result ? highlightSegments(result.text, hitEntries) : []
  const hasBlock = result?.matches.some((m) => m.action === 'block') ?? false
  const hasFlag = result?.matches.some((m) => m.action === 'flag') ?? false

  return (
    <section className="admin-panel" aria-labelledby={`${uid}-heading`}>
      <h3 id={`${uid}-heading`} className="feat-section-title" style={{ margin: 0 }}>
        Test text
      </h3>
      <p className="feat-explain">
        Type a sample message to see which entries it matches. The test uses the <strong>saved</strong> list.
        {dirty && <strong> You have unsaved changes, so save first to test them.</strong>}
      </p>
      <div className="field">
        <label htmlFor={`${uid}-text`}>Sample text</label>
        <textarea
          id={`${uid}-text`}
          className="input"
          rows={3}
          maxLength={5000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid="admin-blocklist-test-text"
        />
      </div>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="btn"
          disabled={!text.trim() || busy}
          onClick={run}
          data-testid="admin-blocklist-test"
        >
          {busy ? 'Testing...' : 'Test against saved list'}
        </button>
      </div>
      {error && <div className="form-error admin-notice">{error}</div>}
      {result && (
        <div className="feat-test-result" style={{ marginTop: 12 }} data-testid="admin-blocklist-result">
          <p className="muted-text" style={{ margin: 0 }}>
            {hasBlock
              ? 'Blocked: this message would be refused.'
              : hasFlag
                ? 'Flagged: this message would be sent and added to the review queue.'
                : 'No match: the blocklist does not act on this text.'}
          </p>
          {result.matches.length > 0 && (
            <ul className="feat-match-list" aria-label="Matching entries">
              {result.matches.map((m) => {
                const entry = saved.find((e) => e.id === m.id)
                return (
                  <li key={m.id}>
                    <span className={`feat-action-chip ${m.action}`}>{m.action === 'block' ? 'Block' : 'Flag'}</span>{' '}
                    <code>{entry?.isRegex ? `/${m.pattern}/` : m.pattern}</code>
                    {entry && <> <SeverityChip severity={entry.severity} /></>}
                  </li>
                )
              })}
            </ul>
          )}
          <p
            className="feat-highlighted"
            aria-label="Sample text with matches highlighted"
            data-testid="admin-blocklist-highlight"
          >
            {segments.map((seg, i) =>
              seg.hit ? (
                <mark key={i} className={`feat-hit ${seg.hit}`} data-action={seg.hit}>
                  {seg.text}
                </mark>
              ) : (
                <span key={i}>{seg.text}</span>
              ),
            )}
          </p>
          <p className="help-text" style={{ margin: 0 }}>
            Highlights are approximate. Flag matches are yellow and block matches are red.
          </p>
        </div>
      )}
    </section>
  )
}
