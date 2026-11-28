import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, req } from '../../api'
import { toast } from '../../ui'
import { renderMarkdown } from '../../markdown'
import type { Me, Message } from '../../types'
import { can } from '../admin/access'
import { diffWords, diffStats } from '../../lib/diff' // ---- algo ---- Myers word diff
import '../../chatfx.css'
import './editdiff.css'

// ---- chatfx ---- The "edited" label as a button that opens the message's earlier versions (oldest to newest).
interface Edit {
  body: string
  editedAt: number
}

const when = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** ---- algo ---- One revision as a word-level diff against the previous one: <del>/<ins> plus screen-reader labels. */
function DiffBody({ before, after }: { before: string; after: string }) {
  const ops = diffWords(before, after)
  const { added, removed } = diffStats(ops)
  return (
    <>
      <div className="edit-diff-summary" data-testid="edit-diff-summary">
        {added === 0 && removed === 0 ? 'No word changes' : `${added ? `+${added} added` : ''}${added && removed ? ', ' : ''}${removed ? `−${removed} removed` : ''}`}
      </div>
      <div className="edit-history-body edit-diff" data-testid="edit-diff">
        {ops.map((op, i) =>
          op.type === 'insert' ? (
            <ins key={i} className="edit-diff-ins" data-testid="edit-diff-ins">
              <span className="sr-only">added: </span>
              {op.text}
              <span className="sr-only"> (end added)</span>
            </ins>
          ) : op.type === 'delete' ? (
            <del key={i} className="edit-diff-del" data-testid="edit-diff-del">
              <span className="sr-only">removed: </span>
              {op.text}
              <span className="sr-only"> (end removed)</span>
            </del>
          ) : (
            <span key={i}>{op.text}</span>
          ),
        )}
      </div>
    </>
  )
}

const isHistoryStaff = (me: Me) => me.role === 'owner' || me.role === 'admin' || can(me, 'delete_messages')

function HistorySheet({ msg, me, onClose }: { msg: Message; me: Me; onClose: () => void }) {
  const [edits, setEdits] = useState<Edit[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showDiff, setShowDiff] = useState(true) // ---- algo ---- changes (diff) or full text
  const base = `/conversations/${msg.conversationId}/messages/${msg.id}/edits`

  useEffect(() => {
    let live = true
    req<{ edits: Edit[] }>('GET', base).then(
      (r) => live && setEdits(r.edits),
      (e: unknown) => live && setError(e instanceof ApiError && e.status === 403 ? 'Edit history is not available for this message.' : 'Could not load the edit history.'),
    )
    return () => {
      live = false
    }
  }, [base])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const clear = async () => {
    try {
      await req<void>('DELETE', base)
      setEdits([])
      toast.success('Edit history cleared')
    } catch {
      toast.error('Could not clear the edit history')
    }
  }

  // Version k was live from edits[k-1].editedAt (the first from when the message was sent); the current one from the last edit.
  const versions = edits
    ? [...edits.map((e, i) => ({ body: e.body, at: i === 0 ? msg.createdAt : edits[i - 1].editedAt, current: false })),
       { body: msg.body, at: edits.length ? edits[edits.length - 1].editedAt : (msg.editedAt ?? msg.createdAt), current: true }]
    : []

  return createPortal(
    <div className="edit-history-backdrop" onMouseDown={onClose}>
      <div
        className="edit-history"
        role="dialog"
        aria-label="Edit history"
        data-testid="edit-history"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="edit-history-head">
          <strong>Edit history</strong>
          {edits && edits.length > 0 && (
            <div className="edit-diff-toggle" role="radiogroup" aria-label="Show">
              <button type="button" role="radio" aria-checked={showDiff} className={showDiff ? 'on' : ''} data-testid="edit-diff-mode-changes" onClick={() => setShowDiff(true)}>
                Changes
              </button>
              <button type="button" role="radio" aria-checked={!showDiff} className={!showDiff ? 'on' : ''} data-testid="edit-diff-mode-text" onClick={() => setShowDiff(false)}>
                Full text
              </button>
            </div>
          )}
          <button type="button" className="edit-history-close" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        {error ? (
          <p className="edit-history-empty">{error}</p>
        ) : edits === null ? (
          <p className="edit-history-empty">Loading…</p>
        ) : edits.length === 0 ? (
          <p className="edit-history-empty" data-testid="edit-history-empty">No earlier versions are kept.</p>
        ) : (
          <ol className="edit-history-list">
            {versions.map((v, i) => (
              <li key={i} className={`edit-history-item${v.current ? ' current' : ''}`} data-testid="edit-history-version">
                <div className="edit-history-when">
                  {v.current ? 'Current' : i === 0 ? 'Original' : `Version ${i + 1}`} · {when(v.at)}
                </div>
                {showDiff && i > 0 ? (
                  <DiffBody before={versions[i - 1].body} after={v.body} />
                ) : (
                  <div className="edit-history-body">{renderMarkdown(v.body, me.username)}</div>
                )}
              </li>
            ))}
          </ol>
        )}
        {isHistoryStaff(me) && edits && edits.length > 0 && (
          <button type="button" className="btn small danger edit-history-clear" data-testid="edit-history-clear" onClick={() => void clear()}>
            Clear history
          </button>
        )}
      </div>
    </div>,
    document.body,
  )
}

export function EditedButton({ msg, me }: { msg: Message; me: Me }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="edited edited-btn"
        data-testid="edited-label"
        title={msg.editedAt ? `Edited ${new Date(msg.editedAt).toLocaleString()}. Show edit history` : 'Show edit history'}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        edited
      </button>
      {open && <HistorySheet msg={msg} me={me} onClose={() => setOpen(false)} />}
    </>
  )
}
// ---- /chatfx ----
