// ---- deleted retention ---- "View" on a deleted message's placeholder, for staff with view_deleted_messages (the owner
// always has it). Fetches GET /api/admin/messages/:id/deleted (audited server-side) and shows the kept content inline,
// clearly marked as deleted, with who deleted it and when. Used by MessageItem (chat and spectating) and the admin
// transcript (TranscriptPane). Kept deletes are purged after the owner's deleted_retention_days (default 30).
import { useEffect, useState } from 'react'
import { errorMessage, req } from '../../api'
import type { Me } from '../../types'
import './deleted-content.css'

export interface DeletedPerson { id: number; username: string | null; displayName: string | null }
export interface DeletedContentData {
  messageId: number
  conversationId: number
  author: DeletedPerson | null
  body: string
  attachment: { url: string; name: string; type: string } | null
  deletedAt: number
  deletedBy: DeletedPerson | null
  deletedByAuthor: boolean
  expiresAt: number | null
}

export const fetchDeletedContent = (messageId: number) => req<DeletedContentData>('GET', `/admin/messages/${messageId}/deleted`)

/** The owner holds every permission; everyone else needs the key (base or custom role). */
export const canViewDeleted = (me: Pick<Me, 'role' | 'permissions'> | null | undefined): boolean =>
  !!me && (me.role === 'owner' || (me.permissions ?? []).includes('view_deleted_messages'))

const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function deleterText(d: DeletedContentData): string {
  if (d.deletedByAuthor) return 'Deleted by the author'
  if (d.deletedBy) return `Deleted by ${d.deletedBy.displayName ?? (d.deletedBy.username ? `@${d.deletedBy.username}` : 'staff')}`
  return 'Deleted by a removed account'
}

/** Whether the stored file is still there (it may have been removed from storage): false on 404/410; null while checking. */
function useFileAvailable(url: string | undefined): boolean | null {
  const [ok, setOk] = useState<boolean | null>(null)
  useEffect(() => {
    if (!url) return
    let live = true
    fetch(url, { method: 'HEAD', credentials: 'same-origin' })
      .then((r) => { if (live) setOk(r.status !== 404 && r.status !== 410) })
      .catch(() => { if (live) setOk(true) }) // offline etc.: let the link or <img> try
    return () => { live = false }
  }, [url])
  return ok
}

function DeletedAttachment({ a }: { a: NonNullable<DeletedContentData['attachment']> }) {
  const available = useFileAvailable(a.url)
  const [broken, setBroken] = useState(false)
  if (available === false || broken) {
    return (
      <div className="dc-file-gone" data-testid="deleted-content-file-gone">
        {a.name || 'Attachment'}: the file is no longer in storage
      </div>
    )
  }
  if (a.type.startsWith('image/')) {
    return (
      <a className="dc-thumb" href={a.url} target="_blank" rel="noreferrer" data-testid="deleted-content-image">
        <img src={a.url} alt={a.name || 'Deleted image'} loading="lazy" onError={() => setBroken(true)} />
      </a>
    )
  }
  return (
    <a className="dc-file" href={a.url} target="_blank" rel="noreferrer" data-testid="deleted-content-file">
      <span aria-hidden="true">📎</span> {a.name || 'Attachment'}
      {a.type && <span className="dc-muted"> · {a.type}</span>}
    </a>
  )
}

export function DeletedContentPanel({ data, onHide }: { data: DeletedContentData; onHide?: () => void }) {
  return (
    <div className="deleted-content" data-testid="deleted-content" role="group" aria-label="Deleted message content">
      <div className="dc-head">
        <span className="dc-tag">Deleted</span>
        <span className="dc-muted">
          {deleterText(data)} · <time dateTime={new Date(data.deletedAt).toISOString()}>{when(data.deletedAt)}</time>
        </span>
        {onHide && (
          <button type="button" className="dc-link" onClick={onHide} data-testid="deleted-content-hide">Hide</button>
        )}
      </div>
      {data.body && <div className="dc-body" data-testid="deleted-content-body">{data.body}</div>}
      {data.attachment && <DeletedAttachment a={data.attachment} />}
      {data.expiresAt != null && (
        <div className="dc-foot dc-muted">Only staff can see this. Erased for good after {when(data.expiresAt)}.</div>
      )}
    </div>
  )
}

/** The "View" button and, once fetched, the inline panel. Renders nothing for viewers without the permission. */
export function DeletedContent({ messageId, me }: { messageId: number; me: Pick<Me, 'role' | 'permissions'> | null | undefined }) {
  const [data, setData] = useState<DeletedContentData | null>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!canViewDeleted(me) || messageId <= 0) return null

  const view = async () => {
    if (data) { setOpen(true); return }
    setLoading(true)
    setError(null)
    try {
      setData(await fetchDeletedContent(messageId))
      setOpen(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  if (open && data) return <DeletedContentPanel data={data} onHide={() => setOpen(false)} />
  return (
    <span className="dc-view">
      <button
        type="button"
        className="dc-link"
        data-testid="deleted-content-view"
        disabled={loading}
        onClick={(e) => { e.stopPropagation(); void view() }}
        title="Staff only: view what this message said (the view is logged)"
      >
        {loading ? 'Loading…' : 'View'}
      </button>
      {error && <span className="dc-error" role="alert" data-testid="deleted-content-error">{error}</span>}
    </span>
  )
}
