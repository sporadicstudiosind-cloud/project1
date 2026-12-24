import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { adminApi, adminUx2Api } from '../../../adminApi'
import { errorMessage } from '../../../api'
import { dayLabel, formatTime, isSameDay } from '../../../format'
import { renderMarkdown } from '../../../markdown'
import type { Message } from '../../../types'
import { confirmDialog } from '../../../ui'
import { fmtDateTime, Guard, Notice, useNotice } from '../shared'
import { convApi, lacksPermission, type TranscriptFilter } from './api'
import { DeletedContent } from '../../chat/DeletedContent' // ---- deleted retention ----
import { store } from '../../../store' // ---- deleted retention ----
import { canModerate } from '../access'

const MSG_PAGE = 50
/** Within this many px of the top, the transcript loads the next older page. */
const TOP_THRESHOLD = 120

const FILTERS: { key: TranscriptFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'hidden', label: 'Hidden' },
  { key: 'deleted', label: 'Deleted' },
  { key: 'attachments', label: 'With attachments' },
  { key: 'system', label: 'System' },
]

interface Anchor { messageId: number | null; nonce: number; label: string }
interface MsgPerms { hideReason: string | null; deleteReason: string | null }

/**
 * The transcript: the newest messages (or a window around one message) with infinite scroll, plus search, filter chips
 * and jump-to-date. While a search or filter is active the list shows only the matches; "Show in context" opens the
 * full transcript centred on one of them. Hide and delete use the existing admin message endpoints.
 */
export function TranscriptPane({
  conversationId,
  messageId,
  reason,
  hideReason,
  deleteReason,
}: {
  conversationId: number
  messageId: number | null
  reason?: string
  hideReason: string | null
  deleteReason: string | null
  onJump?: (messageId: number) => void
}) {
  const [qDraft, setQDraft] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<TranscriptFilter>('all')
  const [date, setDate] = useState('')
  const [anchor, setAnchor] = useState<Anchor>({ messageId, nonce: 0, label: 'Selected message' })
  const { notice, ok, fail, setNotice } = useNotice()
  const ids = useId()

  useEffect(() => {
    const t = window.setTimeout(() => setQ(qDraft.trim()), 300)
    return () => window.clearTimeout(t)
  }, [qDraft])

  const searching = q !== '' || filter !== 'all'
  const showInContext = (id: number, label = 'Selected message') => {
    setQDraft('')
    setQ('')
    setFilter('all')
    setAnchor((a) => ({ messageId: id, nonce: a.nonce + 1, label }))
  }

  const jumpToDate = async () => {
    if (!date) return
    setNotice(null)
    try {
      const t = new Date(`${date}T00:00:00`).getTime()
      const res = await convApi.at(conversationId, t, reason)
      if (res.messageId == null) {
        ok('This conversation has no messages yet.')
        return
      }
      if (!res.exact) ok('No messages on or after that date. Showing the latest message.')
      showInContext(res.messageId, res.exact ? `First message from ${new Date(t).toLocaleDateString()}` : 'Latest message')
    } catch (err) {
      fail(err)
    }
  }

  const perms: MsgPerms = { hideReason, deleteReason }
  return (
    <div className="transcript cv-transcript">
      <div className="cv-ttools">
        <input
          className="input cv-tsearch"
          type="search"
          placeholder="Search this conversation"
          aria-label="Search this conversation"
          data-testid="admin-transcript-search"
          value={qDraft}
          onChange={(e) => setQDraft(e.target.value)}
        />
        <form
          className="cv-date"
          onSubmit={(e) => {
            e.preventDefault()
            void jumpToDate()
          }}
        >
          <label htmlFor={`${ids}-date`} className="sr-only">Jump to date</label>
          <input id={`${ids}-date`} className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} data-testid="admin-transcript-date" />
          <button type="submit" className="btn small" disabled={!date}>Jump to date</button>
        </form>
      </div>
      <div className="cv-chips" role="group" aria-label="Show messages">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`filter-chip${filter === f.key ? ' active' : ''}`}
            aria-pressed={filter === f.key}
            data-testid={`admin-transcript-filter-${f.key}`}
            onClick={() => setFilter(f.key)}
          >
            {filter === f.key && <span aria-hidden="true">✓ </span>}
            {f.label}
          </button>
        ))}
      </div>
      <Notice notice={notice} />
      {searching ? (
        <Results key={`${q}|${filter}`} conversationId={conversationId} q={q} filter={filter} reason={reason} perms={perms} onContext={showInContext} />
      ) : (
        <Window key={anchor.nonce} conversationId={conversationId} anchor={anchor} reason={reason} perms={perms} />
      )}
    </div>
  )
}

/** Hide/unhide and delete with the existing confirmations; patches the message in place. */
function useMessageActions(patch: (id: number, change: (m: Message) => Message) => void) {
  const { notice, ok, fail, setNotice } = useNotice()
  const toggleHidden = async (m: Message) => {
    const hidden = !m.moderation?.hidden
    if (hidden) {
      const yes = await confirmDialog({
        title: 'Hide this message?',
        body: 'Members see a hidden placeholder instead of the text. You can unhide it later.',
        confirmLabel: 'Hide',
        danger: true,
      })
      if (!yes) return
    }
    setNotice(null)
    try {
      await adminApi.setMessageHidden(m.id, hidden)
      patch(m.id, (x) => ({ ...x, moderation: { status: x.moderation?.status ?? null, flagId: x.moderation?.flagId ?? null, hidden } }))
      ok(hidden ? 'Message hidden from members' : 'Message visible again')
    } catch (err) {
      fail(err)
    }
  }
  const remove = async (m: Message) => {
    const yes = await confirmDialog({
      title: 'Delete this message for everyone?',
      body: 'The text and attachment are removed for everyone. The deletion is recorded in the audit log.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!yes) return
    setNotice(null)
    try {
      await adminApi.deleteMessage(m.id)
      patch(m.id, (x) => ({ ...x, body: '', attachment: null, deleted: true, reactions: [] }))
      ok('Message deleted')
    } catch (err) {
      fail(err)
    }
  }
  return { notice, toggleHidden, remove }
}

function MessageCard({
  m,
  target,
  perms,
  onHide,
  onDelete,
  onContext,
}: {
  m: Message
  /** Tag text when this is the linked/selected message. */
  target: string | null
  perms: MsgPerms
  onHide: (m: Message) => void
  onDelete: (m: Message) => void
  onContext?: (id: number) => void
}) {
  const hidden = !!m.moderation?.hidden
  const system = m.kind === 'system'
  const me = store.getState().me
  const may = (key: string) => !!me && canModerate(me, m.author, key) // never on someone of your own rank or above
  return (
    <article
      className={`t-msg${hidden ? ' is-hidden' : ''}${m.deleted ? ' is-deleted' : ''}${system ? ' is-system' : ''}${target ? ' ux2-msg-focus' : ''}`}
      data-message-id={m.id}
      data-testid="admin-transcript-message"
      tabIndex={target ? -1 : undefined}
    >
      <header className="t-msg-head">
        <span className="t-author">{system ? 'System notice' : m.author?.displayName ?? 'Unknown'}</span>
        {!system && m.author?.username && <span className="muted-text">@{m.author.username}</span>}
        <time className="muted-text ux2-msg-time" dateTime={new Date(m.createdAt).toISOString()} title={fmtDateTime(m.createdAt)}>
          {onContext ? fmtDateTime(m.createdAt) : formatTime(m.createdAt)}
        </time>
        {m.editedAt && !m.deleted && <span className="muted-text">(edited)</span>}
        {target && <span className="ux2-tag">{target}</span>}
        {system && <span className="ux2-tag">System</span>}
        {hidden && <span className="hidden-tag" data-testid="admin-msg-hidden-tag">Hidden</span>}
        {m.deleted && <span className="ux2-tag is-deleted" data-testid="admin-msg-deleted-tag">Deleted</span>}
        {m.moderation?.status === 'flagged' && <span className="status-chip flag-open"><span aria-hidden="true">⚑ </span>Flagged</span>}
      </header>
      <div className="t-body">
        {m.deleted ? (
          <><em className="muted-text">Message deleted</em><DeletedContent messageId={m.id} me={store.getState().me} /></>
        ) : m.body ? renderMarkdown(m.body) : null}
      </div>
      {!m.deleted && m.attachment && (
        <a className="cv-attach" href={m.attachment.url} target="_blank" rel="noreferrer">
          <span aria-hidden="true">📎</span> {m.attachment.name || 'Attachment'}
          <span className="muted-text"> · {m.attachment.type || 'file'}</span>
        </a>
      )}
      <div className="t-actions">
        {onContext && (
          <button type="button" className="btn small ghost" data-testid="admin-msg-context" onClick={() => onContext(m.id)}>
            Show in context
          </button>
        )}
        {!m.deleted && !system && (
          <>
            {/* ---- v4:CLIENT-ADMIN ---- */}
            {/* A missing permission (hide_messages / delete_messages) removes the control entirely. */}
            {may('hide_messages') && !lacksPermission(perms.hideReason) && (
              <Guard allowed={!perms.hideReason} reason={perms.hideReason}>
                <button type="button" className="btn small ghost" data-testid="admin-msg-hide" onClick={() => onHide(m)}>
                  {hidden ? 'Unhide' : 'Hide'}
                </button>
              </Guard>
            )}
            {may('delete_messages') && !lacksPermission(perms.deleteReason) && (
              <Guard allowed={!perms.deleteReason} reason={perms.deleteReason}>
                <button type="button" className="btn small ghost danger" data-testid="admin-msg-delete" onClick={() => onDelete(m)}>
                  Delete
                </button>
              </Guard>
            )}
            {/* ---- end v4:CLIENT-ADMIN ---- */}
          </>
        )}
      </div>
    </article>
  )
}

/** Search / filter results: newest matches first in pages, each page shown oldest-first. */
function Results({
  conversationId,
  q,
  filter,
  reason,
  perms,
  onContext,
}: {
  conversationId: number
  q: string
  filter: TranscriptFilter
  reason?: string
  perms: MsgPerms
  onContext: (id: number) => void
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const patch = (id: number, change: (m: Message) => Message) => setMessages((cur) => cur.map((m) => (m.id === id ? change(m) : m)))
  const actions = useMessageActions(patch)

  useEffect(() => {
    let cancelled = false
    convApi
      .find(conversationId, { q, filter, reason })
      .then((res) => {
        if (cancelled) return
        setMessages(res.messages)
        setHasMore(res.hasMore)
        setTotal(res.total)
      })
      .catch((err) => !cancelled && setError(errorMessage(err)))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [conversationId, q, filter, reason])

  const more = async () => {
    const first = messages[0]
    if (!first) return
    setLoading(true)
    try {
      const res = await convApi.find(conversationId, { q, filter, reason, before: first.id })
      setMessages((cur) => [...res.messages, ...cur])
      setHasMore(res.hasMore)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  const label = FILTERS.find((f) => f.key === filter)?.label.toLowerCase()
  return (
    <>
      <Notice notice={actions.notice} />
      <p className="muted-text cv-results-count" role="status" aria-live="polite" data-testid="admin-transcript-results">
        {loading && total === null ? 'Searching…' : `${total ?? messages.length} ${filter === 'all' ? '' : `${label} `}message${total === 1 ? '' : 's'}${q ? ` matching “${q}”` : ''}`}
      </p>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="transcript-list" data-testid="admin-transcript">
        {hasMore && (
          <div className="transcript-more">
            <button type="button" className="btn small" disabled={loading} onClick={() => void more()}>
              {loading ? 'Loading...' : 'Load older matches'}
            </button>
          </div>
        )}
        {messages.map((m) => (
          <MessageCard key={m.id} m={m} target={null} perms={perms} onHide={(x) => void actions.toggleHidden(x)} onDelete={(x) => void actions.remove(x)} onContext={onContext} />
        ))}
        {!loading && messages.length === 0 && !error && <p className="muted-text table-empty">No messages match.</p>}
      </div>
    </>
  )
}

/** The continuous transcript: newest page, or a window centred on the anchor message. */
function Window({ conversationId, anchor, reason, perms }: { conversationId: number; anchor: Anchor; reason?: string; perms: MsgPerms }) {
  const messageId = anchor.messageId
  const [messages, setMessages] = useState<Message[]>([])
  const [hasOlder, setHasOlder] = useState(false)
  const [hasNewer, setHasNewer] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadingNewer, setLoadingNewer] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  // Height before a prepend, so the reader's place survives the new rows above.
  const anchorRef = useRef<{ height: number } | null>(null)
  const placed = useRef(false)
  // Set by "Jump to latest": the next placement opens at the bottom even if the target is in view.
  const toBottom = useRef(false)
  const patch = (id: number, change: (m: Message) => Message) => setMessages((cur) => cur.map((m) => (m.id === id ? change(m) : m)))
  const actions = useMessageActions(patch)
  const { fail, notice } = useNotice()

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    adminUx2Api
      .conversationWindow(conversationId, messageId ? { around: messageId, limit: MSG_PAGE, reason } : { limit: MSG_PAGE, reason })
      .then((res) => {
        if (cancelled) return
        setMessages(res.messages)
        setHasOlder(res.hasMore)
        setHasNewer(res.hasNewer ?? false)
        setMissing(messageId !== null && !res.messages.some((m) => m.id === messageId))
        setLoaded(true)
      })
      .catch((err) => {
        if (cancelled) return
        // A linked message that no longer exists: fall back to the newest messages.
        if (messageId !== null) {
          setMissing(true)
          adminUx2Api.conversationWindow(conversationId, { limit: MSG_PAGE, reason }).then((res) => {
            if (cancelled) return
            setMessages(res.messages)
            setHasOlder(res.hasMore)
            setLoaded(true)
          }).catch((e) => !cancelled && setError(errorMessage(e)))
        } else setError(errorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, messageId, reason])

  // Place the viewport: centre the target (and focus it), or open at the newest message. Prepends keep the reader's place.
  useLayoutEffect(() => {
    const el = listRef.current
    if (!loaded || !el) return
    if (anchorRef.current) {
      el.scrollTop += el.scrollHeight - anchorRef.current.height
      anchorRef.current = null
      return
    }
    if (placed.current) return
    placed.current = true
    const wantBottom = toBottom.current
    toBottom.current = false
    const target = messageId && !wantBottom ? el.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`) : null
    if (target) {
      target.scrollIntoView({ block: 'center' })
      target.focus({ preventScroll: true })
    } else el.scrollTop = el.scrollHeight
  }, [messages, loaded, messageId])

  const loadOlder = async () => {
    const first = messages[0]
    if (!first || loadingOlder) return
    setLoadingOlder(true)
    const el = listRef.current
    anchorRef.current = el ? { height: el.scrollHeight } : null
    try {
      const res = await adminUx2Api.conversationWindow(conversationId, { before: first.id, limit: MSG_PAGE, reason })
      if (res.messages.length === 0) anchorRef.current = null
      setMessages((cur) => {
        const seen = new Set(cur.map((m) => m.id))
        return [...res.messages.filter((m) => !seen.has(m.id)), ...cur]
      })
      setHasOlder(res.hasMore)
    } catch (err) {
      anchorRef.current = null
      fail(err)
    } finally {
      setLoadingOlder(false)
    }
  }

  const loadNewer = async () => {
    const last = messages[messages.length - 1]
    if (!last || loadingNewer) return
    setLoadingNewer(true)
    try {
      const res = await adminUx2Api.conversationWindow(conversationId, { after: last.id, limit: MSG_PAGE, reason })
      setMessages((cur) => {
        const seen = new Set(cur.map((m) => m.id))
        return [...cur, ...res.messages.filter((m) => !seen.has(m.id))]
      })
      setHasNewer(res.hasNewer ?? false)
    } catch (err) {
      fail(err)
    } finally {
      setLoadingNewer(false)
    }
  }

  /** Replaces the window with the newest page and opens at the bottom. */
  const jumpToLatest = async () => {
    setLoadingNewer(true)
    try {
      const res = await adminUx2Api.conversationWindow(conversationId, { limit: MSG_PAGE, reason })
      placed.current = false
      toBottom.current = true
      setMessages(res.messages)
      setHasOlder(res.hasMore)
      setHasNewer(false)
      setMissing(false)
    } catch (err) {
      fail(err)
    } finally {
      setLoadingNewer(false)
    }
  }

  const onScroll = () => {
    const el = listRef.current
    if (!el || !hasOlder || loadingOlder || messages.length === 0) return
    if (el.scrollTop < TOP_THRESHOLD) void loadOlder()
  }

  return (
    <>
      {(hasNewer || messageId !== null) && (
        <div className="cv-latest">
          <button type="button" className="btn small ghost" onClick={() => void jumpToLatest()} disabled={loadingNewer}>
            Jump to latest
          </button>
        </div>
      )}
      <Notice notice={notice} />
      <Notice notice={actions.notice} />
      {missing && (
        <div className="notice-ok ux2-transcript-notice" role="status" data-testid="admin-transcript-missing">
          That message is not in this part of the transcript. Showing the latest messages instead.
        </div>
      )}
      {error && <div className="form-error" role="alert">{error}</div>}
      {loading && <p className="muted-text">Loading transcript...</p>}
      <div className="transcript-list" data-testid="admin-transcript" ref={listRef} onScroll={onScroll}>
        {hasOlder && (
          <div className="transcript-more">
            <button type="button" className="btn small" disabled={loadingOlder} onClick={() => void loadOlder()}>
              {loadingOlder ? 'Loading...' : 'Load older messages'}
            </button>
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1]
          return (
            <div key={m.id}>
              {(!prev || !isSameDay(prev.createdAt, m.createdAt)) && (
                <div className="ux2-day" role="separator">
                  <span>{dayLabel(m.createdAt)}</span>
                </div>
              )}
              <MessageCard
                m={m}
                target={messageId !== null && m.id === messageId ? anchor.label : null}
                perms={perms}
                onHide={(x) => void actions.toggleHidden(x)}
                onDelete={(x) => void actions.remove(x)}
              />
            </div>
          )
        })}
        {hasNewer && (
          <div className="ux2-edge-tools">
            <button type="button" className="btn small" disabled={loadingNewer} onClick={() => void loadNewer()}>
              {loadingNewer ? 'Loading...' : 'Load newer messages'}
            </button>
          </div>
        )}
        {!loading && loaded && messages.length === 0 && !error && <p className="muted-text table-empty">No messages yet.</p>}
      </div>
    </>
  )
}
