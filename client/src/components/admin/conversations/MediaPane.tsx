import { useEffect, useState } from 'react'
import { errorMessage } from '../../../api'
import { confirmDialog } from '../../../ui'
import { fmtDateTime, Guard, Notice, useNotice } from '../shared'
import { fmtBytes, nf } from '../analytics/charts'
import { Loading } from '../analytics/parts'
import { systemApi } from '../system/types'
import { convApi, lacksPermission, type ConvMedia } from './api'

const KIND_LABEL: Record<ConvMedia['kind'], string> = { image: 'Image', gif: 'GIF', video: 'Video', audio: 'Voice / audio', file: 'File' }

/**
 * Attachments in this conversation, newest first. Images show as thumbnails, everything else as file rows. Deleting
 * uses the storage endpoint (DELETE /api/admin/system/files/:key), so it needs view_system plus delete_messages from
 * the base role; without them the grid is view-only.
 */
/** `canDeleteFiles`: view_system plus delete_messages from the base role (me.basePermissions), as the server requires. */
export function MediaPane({ conversationId, reason, onJump, canDeleteFiles = true }: { conversationId: number; reason?: string; onJump: (messageId: number) => void; canDeleteFiles?: boolean }) {
  const [items, setItems] = useState<ConvMedia[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [canDelete, setCanDelete] = useState<string | null>('Loading')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { notice, ok, fail, setNotice } = useNotice()

  const load = async (before?: number) => {
    setLoading(true)
    try {
      const res = await convApi.media(conversationId, before, reason)
      setItems((cur) => (before ? [...cur, ...res.items] : res.items))
      if (res.total !== null) setTotal(res.total)
      setHasMore(res.hasMore)
      setCanDelete(res.canDelete)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, reason])

  const remove = async (it: ConvMedia) => {
    if (!it.key) return
    const yes = await confirmDialog({
      title: `Delete ${it.name}?`,
      body: 'The file is removed from storage and from every message, avatar or emoji that uses it. This cannot be undone and is recorded in the audit log.',
      confirmLabel: 'Delete file',
      danger: true,
    })
    if (!yes) return
    setNotice(null)
    try {
      const res = await systemApi.deleteFile(it.key)
      setItems((cur) => cur.filter((x) => x.key !== it.key))
      setTotal((t) => (t == null ? t : Math.max(0, t - 1)))
      ok(`Deleted ${it.name}${res.bytes ? ` (${fmtBytes(res.bytes)})` : ''}`)
    } catch (err) {
      fail(err)
    }
  }

  if (!items.length && loading) return <Loading error={error} />
  const images = items.filter((i) => i.kind === 'image' || i.kind === 'gif')
  const files = items.filter((i) => i.kind !== 'image' && i.kind !== 'gif')
  // Without the permissions to delete files, no Delete controls render (and no "view only" hint).
  const showDelete = canDeleteFiles && !lacksPermission(canDelete) && canDelete !== 'Loading'
  const deleteGuard = (it: ConvMedia) => canDelete ?? (it.key ? null : 'Stored outside SillyChat (for example a GIF link), so there is nothing to delete')

  return (
    <div className="an-view" data-testid="admin-conversation-media">
      <p className="muted-text" role="status">
        {total === null ? '' : `${nf(total)} attachment${total === 1 ? '' : 's'}`}
      </p>
      <Notice notice={notice} />
      {error && <div className="form-error" role="alert">{error}</div>}
      {images.length > 0 && (
        <ul className="cv-media-grid" aria-label="Images">
          {images.map((it) => (
            <li key={it.messageId} className={`cv-media-tile${it.hidden ? ' is-hidden' : ''}`} data-testid="admin-conversation-media-item">
              <a href={it.url} target="_blank" rel="noreferrer" className="cv-media-thumb">
                <img src={it.url} alt={it.name} loading="lazy" />
              </a>
              <div className="cv-media-meta">
                <span className="cv-media-name" title={it.name}>{it.name}</span>
                <span className="muted-text">{it.author?.displayName ?? 'Unknown'} · <time dateTime={new Date(it.createdAt).toISOString()}>{fmtDateTime(it.createdAt)}</time></span>
                {it.hidden && <span className="hidden-tag">Hidden</span>}
              </div>
              <div className="cv-media-actions">
                <button type="button" className="btn small ghost" onClick={() => onJump(it.messageId)}>In transcript</button>
                {showDelete && (
                  <Guard allowed={!deleteGuard(it)} reason={deleteGuard(it)}>
                    <button type="button" className="btn small ghost danger" onClick={() => void remove(it)} aria-label={`Delete ${it.name}`}>Delete</button>
                  </Guard>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <ul className="cv-file-list" aria-label="Other files">
          {files.map((it) => (
            <li key={it.messageId} className="cv-file-row" data-testid="admin-conversation-media-item">
              <span className="cv-file-kind">{KIND_LABEL[it.kind]}</span>
              <a href={it.url} target="_blank" rel="noreferrer" className="cv-media-name">{it.name}</a>
              <span className="muted-text">{it.author?.displayName ?? 'Unknown'} · {fmtDateTime(it.createdAt)}</span>
              {it.hidden && <span className="hidden-tag">Hidden</span>}
              <span className="cv-row-actions">
                <button type="button" className="btn small ghost" onClick={() => onJump(it.messageId)}>In transcript</button>
                {showDelete && (
                  <Guard allowed={!deleteGuard(it)} reason={deleteGuard(it)}>
                    <button type="button" className="btn small ghost danger" onClick={() => void remove(it)} aria-label={`Delete ${it.name}`}>Delete</button>
                  </Guard>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!loading && items.length === 0 && !error && <p className="muted-text table-empty">No attachments in this conversation.</p>}
      {hasMore && (
        <div className="transcript-more">
          <button type="button" className="btn small" disabled={loading} onClick={() => void load(items[items.length - 1]?.messageId)}>
            {loading ? 'Loading...' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  )
}
