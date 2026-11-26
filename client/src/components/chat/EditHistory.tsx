import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, req } from '../../api'
import { toast } from '../../ui'
import { renderMarkdown } from '../../markdown'
import type { Me, Message } from '../../types'
import { can } from '../admin/access'
import '../../chatfx.css'

// ---- chatfx ---- The "edited" label as a button that opens the message's earlier versions (oldest to newest).
interface Edit {
  body: string
  editedAt: number
}

const when = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const isHistoryStaff = (me: Me) => me.role === 'owner' || me.role === 'admin' || can(me, 'delete_messages')

function HistorySheet({ msg, me, onClose }: { msg: Message; me: Me; onClose: () => void }) {
  const [edits, setEdits] = useState<Edit[] | null>(null)
  const [error, setError] = useState<string | null>(null)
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
                <div className="edit-history-body">{renderMarkdown(v.body, me.username)}</div>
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
