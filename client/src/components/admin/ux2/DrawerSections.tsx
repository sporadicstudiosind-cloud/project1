import { useState } from 'react'
import { adminUx2Api } from '../../../adminApi'
import type { AdminNote, AdminUser, Flag } from '../../../types'
import { confirmDialog } from '../../../ui'
import { fmtDate, fmtDateTime, Guard, SeverityChip, useLoader, useNotice, Notice } from '../shared'
import { sourceLabel } from '../ModerationTab'

export const NOTE_MAX = 2000

/** Overview numbers for the drawer. Message count and join date come from the user record. */
export function ActivitySection({ user, conversationCount, openFlags }: { user: AdminUser; conversationCount: number; openFlags: number }) {
  return (
    <section className="drawer-section" aria-labelledby="ux2-activity-h">
      <h4 id="ux2-activity-h">Activity</h4>
      <dl className="ux2-activity" data-testid="admin-activity">
        <div>
          <dt>Messages</dt>
          <dd>{user.messageCount.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Conversations</dt>
          <dd>{conversationCount}</dd>
        </div>
        <div>
          <dt>Joined</dt>
          <dd>{fmtDate(user.createdAt)}</dd>
        </div>
        <div>
          <dt>Last seen</dt>
          <dd>{user.lastSeen ? fmtDateTime(user.lastSeen) : 'Never'}</dd>
        </div>
        <div>
          <dt>Strikes</dt>
          <dd>{user.strikes}</dd>
        </div>
        <div>
          <dt>Open flags</dt>
          <dd>{openFlags}</dd>
        </div>
      </dl>
    </section>
  )
}

/** Strikes come from upheld flags, newest first. Resets are not in this list. */
export function StrikesTimeline({ flags, strikes }: { flags: Flag[] | null; strikes: number }) {
  const upheld = (flags ?? [])
    .filter((f) => f.status === 'upheld')
    .sort((a, b) => (b.reviewedAt ?? b.createdAt) - (a.reviewedAt ?? a.createdAt))
  return (
    <section className="drawer-section" aria-labelledby="ux2-strikes-h">
      <h4 id="ux2-strikes-h">Strikes timeline</h4>
      <p className="muted-text">
        {strikes} current {strikes === 1 ? 'strike' : 'strikes'}. Shows upheld flags; a reset clears the count but not this list.
      </p>
      {upheld.length === 0 ? (
        <p className="muted-text">No upheld flags on record.</p>
      ) : (
        <ol className="ux2-timeline" data-testid="admin-strikes">
          {upheld.map((f) => (
            <li key={f.id}>
              <span className="muted-text">{fmtDateTime(f.reviewedAt ?? f.createdAt)}</span>
              <span>
                <SeverityChip severity={f.severity} /> {f.reason || f.categories.map((c) => c.replace(/_/g, ' ')).join(', ') || 'No reason'}
              </span>
              <span className="muted-text">{sourceLabel(f)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

/** Private notes and formal warnings. A warning is pushed to the user live. */
// ---- v4:CLIENT-ADMIN ----
/**
 * Notes stay open to anyone who can view the user. Warnings (sending and deleting) need Suspend users: without `canWarn`
 * those controls are not rendered at all. `warnReason` explains a hierarchy block on an otherwise permitted warning.
 */
export function NotesSection({ userId, onChanged, canWarn = false, warnReason = null }: { userId: number; onChanged: () => void; canWarn?: boolean; warnReason?: string | null }) {
  const notes = useLoader(() => adminUx2Api.userNotes(userId), [userId])
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { notice, ok, fail, setNotice } = useNotice()
  const list: AdminNote[] = notes.data?.notes ?? []
  const over = body.length > NOTE_MAX

  const submit = async (kind: 'note' | 'warning') => {
    const text = body.trim()
    if (!text) {
      setError('Write the note or warning first.')
      return
    }
    if (text.length > NOTE_MAX) {
      setError(`Keep it under ${NOTE_MAX} characters.`)
      return
    }
    setError(null)
    if (kind === 'warning') {
      const yes = await confirmDialog({
        title: 'Send warning?',
        body: 'The user sees this warning right away, and it is recorded in the audit log.',
        confirmLabel: 'Send warning',
        danger: true,
      })
      if (!yes) return
    }
    setBusy(true)
    setNotice(null)
    try {
      await adminUx2Api.addUserNote(userId, kind, text)
      setBody('')
      ok(kind === 'warning' ? 'Warning sent' : 'Note saved')
      notes.reload()
      onChanged()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (note: AdminNote) => {
    const yes = await confirmDialog({
      title: 'Delete this note?',
      body: 'This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!yes) return
    setNotice(null)
    try {
      await adminUx2Api.deleteNote(note.id)
      notes.reload()
    } catch (err) {
      fail(err)
    }
  }

  return (
    <section className="drawer-section" aria-labelledby="ux2-notes-h" data-testid="admin-notes">
      <h4 id="ux2-notes-h">Notes and warnings</h4>
      <Notice notice={notice} />
      {notes.error && <div className="form-error">{notes.error}</div>}
      {notes.loading && !notes.data && <p className="muted-text">Loading notes...</p>}
      {notes.data && list.length === 0 && <p className="muted-text">No notes yet. Notes are visible to admins only.</p>}
      <ul className="ux2-notes">
        {list.map((n) => (
          <li key={n.id} className={`ux2-note${n.kind === 'warning' ? ' is-warning' : ''}`} data-testid="admin-note-item" data-kind={n.kind}>
            <div className="ux2-note-head">
              <span className={`status-chip ${n.kind === 'warning' ? 'banned' : 'ok'}`}>{n.kind === 'warning' ? 'Warning' : 'Note'}</span>
              <span className="muted-text">{n.admin?.displayName ?? 'Admin'}</span>
              <span className="muted-text">{fmtDateTime(n.createdAt)}</span>
            </div>
            <p className="ux2-note-body">{n.body}</p>
            {(n.kind !== 'warning' || canWarn) && (
              <div className="ux2-note-foot">
                <button type="button" className="btn small ghost danger" data-testid="admin-note-delete" onClick={() => void remove(n)}>
                  Delete
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <label className="field">
        <span className="label">New note (admins only)</span>
        <textarea
          className="input"
          rows={3}
          maxLength={NOTE_MAX + 200}
          value={body}
          data-testid="admin-note-input"
          aria-invalid={!!error || over}
          aria-describedby="ux2-note-count"
          onChange={(e) => {
            setBody(e.target.value)
            if (error) setError(null)
          }}
        />
      </label>
      <div className="ux2-counter" id="ux2-note-count" aria-live="polite">
        <span className={over ? 'is-over' : ''}>
          {body.length} / {NOTE_MAX}
        </span>
      </div>
      {error && (
        <p className="ux2-field-error" role="alert">
          {error}
        </p>
      )}
      <div className="btn-row">
        <button type="button" className="btn" data-testid="admin-note-add" disabled={busy || !body.trim() || over} onClick={() => void submit('note')}>
          Save note
        </button>
        {canWarn && (
          <Guard allowed={!warnReason} reason={warnReason}>
            <button type="button" className="btn danger" data-testid="admin-note-warn" disabled={busy || !body.trim() || over} onClick={() => void submit('warning')}>
              Send warning...
            </button>
          </Guard>
        )}
      </div>
    </section>
  )
}
