import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { adminApi, adminUx2Api } from '../../adminApi'
import { errorMessage } from '../../api'
import { dayLabel, formatTime, isSameDay } from '../../format'
import { renderMarkdown } from '../../markdown'
import type { AdminConversation, Message } from '../../types'
import { confirmDialog } from '../../ui'
import type { Me } from '../../types'
// ---- v4:CLIENT-ADMIN imports ----
import { missing, useSafety } from './access'
import { askReason, fmtDateTime, Guard, Notice, Pager, useLoader, useNotice } from './shared'
// ---- end v4:CLIENT-ADMIN imports ----
import { takeTranscriptFocus } from './ux2/transcriptFocus'
import './ux2/ux2.css'

const PAGE_SIZE = 30
const MSG_PAGE = 50
/** Within this many px of the top, the transcript loads the next older page. */
const TOP_THRESHOLD = 120

/** What the transcript shows: the newest messages, or a window centred on one message. */
interface View {
  conversationId: number
  messageId: number | null
  /** Changes on every selection so re-opening the same conversation remounts the transcript. */
  nonce: number
  /** v4: the reason given to open this transcript (sent with every window request when required). */
  reason?: string
}

function titleOf(c: AdminConversation): string {
  return c.name ?? (c.type === 'dm' ? c.members.map((m) => m.displayName).join(' & ') : 'Group')
}

export function ConversationsTab({ me, focusId, onFocusConsumed }: { me: Me; focusId: number | null; onFocusConsumed: () => void }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [view, setView] = useState<View | null>(null)
  // Summaries seen so far. The header keeps its name when a search hides the row.
  const [summaries, setSummaries] = useState<Record<number, AdminConversation>>({})
  const nonce = useRef(0)
  const list = useLoader(() => adminApi.conversations(q, page), [q, page])
  // ---- v4:CLIENT-ADMIN ----
  const policy = useSafety()
  // ---- end v4:CLIENT-ADMIN ----

  useEffect(() => {
    const items = list.data?.conversations
    if (!items || items.length === 0) return
    setSummaries((cur) => {
      const next = { ...cur }
      for (const c of items) next[c.id] = c
      return next
    })
  }, [list.data])

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(input.trim())
      setPage(1)
    }, 250)
    return () => window.clearTimeout(t)
  }, [input])

  // Jumping here from the moderation queue opens that conversation, centred on the flagged message.
  useEffect(() => {
    if (focusId === null) return
    const messageId = takeTranscriptFocus(focusId)
    onFocusConsumed()
    void openView(focusId, messageId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, onFocusConsumed])

  // ---- v4:CLIENT-ADMIN ----
  /** Opens a transcript. With safety_transcript_reason on, the admin first states why (kept in the audit log). */
  const openView = async (conversationId: number, messageId: number | null) => {
    let reason: string | undefined
    if (policy.transcriptReason) {
      const entered = await askReason({ title: 'Why are you reading this conversation?', confirmLabel: 'Open transcript', required: true })
      if (entered === null) return
      reason = entered
    }
    nonce.current += 1
    setView({ conversationId, messageId, nonce: nonce.current, reason })
  }

  const select = (c: AdminConversation) => {
    setSummaries((cur) => ({ ...cur, [c.id]: c }))
    void openView(c.id, null)
  }
  // ---- end v4:CLIENT-ADMIN ----

  const activeId = view?.conversationId ?? null
  const summary = view ? summaries[view.conversationId] ?? null : null

  return (
    <div className={`admin-split${view ? ' is-transcript-open' : ''}`}>
      <div className="admin-split-list">
        <input
          className="input"
          type="search"
          placeholder="Search conversations"
          aria-label="Search conversations"
          data-testid="admin-conversation-search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        {list.error && <div className="form-error">{list.error}</div>}
        <ul className="conv-admin-list">
          {(list.data?.conversations ?? []).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={`conv-admin-row${c.id === activeId ? ' active' : ''}`}
                data-testid="admin-conversation-row"
                aria-current={c.id === activeId ? 'true' : undefined}
                onClick={() => select(c)}
              >
                <span className="conv-admin-title">{titleOf(c)}</span>
                <span className="muted-text conv-admin-meta">
                  {c.type === 'dm' ? 'DM' : 'Group'} · {c.memberCount} members · {c.messageCount} messages
                </span>
                <span className="muted-text conv-admin-meta">Last activity {fmtDateTime(c.lastMessageAt)}</span>
              </button>
            </li>
          ))}
        </ul>
        {!list.loading && (list.data?.conversations.length ?? 0) === 0 && !list.error && (
          <p className="muted-text table-empty">No conversations match.</p>
        )}
        <Pager page={page} total={list.data?.total ?? 0} pageSize={PAGE_SIZE} onPage={setPage} />
      </div>

      <div className="admin-split-main">
        {view === null ? (
          <p className="muted-text">Select a conversation to read its transcript.</p>
        ) : (
          <Transcript
            key={`${view.conversationId}:${view.nonce}`}
            conversationId={view.conversationId}
            messageId={view.messageId}
            reason={view.reason}
            hideReason={missing(me, 'hide_messages')}
            deleteReason={missing(me, 'delete_messages')}
            summary={summary}
            onBack={() => setView(null)}
          />
        )}
      </div>
    </div>
  )
}

function Transcript({
  conversationId,
  messageId,
  reason,
  hideReason,
  deleteReason,
  summary,
  onBack,
}: {
  conversationId: number
  messageId: number | null
  reason?: string
  /** Why hiding is unavailable (null = allowed). */
  hideReason: string | null
  deleteReason: string | null
  summary: AdminConversation | null
  onBack: () => void
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [hasOlder, setHasOlder] = useState(false)
  const [hasNewer, setHasNewer] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadingNewer, setLoadingNewer] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const { notice, ok, fail, setNotice } = useNotice()
  const listRef = useRef<HTMLDivElement>(null)
  // Height before a prepend, so the reader's place survives the new rows above.
  const anchorRef = useRef<{ height: number } | null>(null)
  const placed = useRef(false)
  // Set by "Jump to latest": the next placement opens at the bottom even if the target is in view.
  const toBottom = useRef(false)

  // Initial window: the newest messages, or the messages around the jump target.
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
        if (!cancelled) setError(errorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, messageId, reason])

  // Place the viewport: centre the jump target, or open at the newest message. Prepends keep the reader's place.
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
    if (target) target.scrollIntoView({ block: 'center' })
    else el.scrollTop = el.scrollHeight
  }, [messages, loaded, messageId])

  const mergeOlder = (incoming: Message[]) =>
    setMessages((cur) => {
      const seen = new Set(cur.map((m) => m.id))
      return [...incoming.filter((m) => !seen.has(m.id)), ...cur]
    })

  const loadOlder = async () => {
    const first = messages[0]
    if (!first || loadingOlder) return
    setLoadingOlder(true)
    const el = listRef.current
    anchorRef.current = el ? { height: el.scrollHeight } : null
    try {
      const res = await adminUx2Api.conversationWindow(conversationId, { before: first.id, limit: MSG_PAGE, reason })
      if (res.messages.length === 0) anchorRef.current = null
      mergeOlder(res.messages)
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

  const patchMessage = (id: number, change: (m: Message) => Message) =>
    setMessages((cur) => cur.map((m) => (m.id === id ? change(m) : m)))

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
      patchMessage(m.id, (x) => ({
        ...x,
        moderation: { status: x.moderation?.status ?? null, flagId: x.moderation?.flagId ?? null, hidden },
      }))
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
      patchMessage(m.id, (x) => ({ ...x, body: '', attachment: null, deleted: true, reactions: [] }))
      ok('Message deleted')
    } catch (err) {
      fail(err)
    }
  }

  const title = summary ? titleOf(summary) : `Conversation #${conversationId}`

  return (
    <div className="transcript">
      <button type="button" className="btn small ux2-back" onClick={onBack}>
        ← Back to conversations
      </button>
      <header className="transcript-head">
        <div>
          <h3>{title}</h3>
          {summary ? (
            <span className="muted-text">
              {summary.type === 'dm' ? 'Direct message' : 'Group'} · {summary.memberCount} members:{' '}
              {summary.members.map((m) => `@${m.username}`).join(', ')}
            </span>
          ) : (
            <span className="muted-text">Search the list to see its members.</span>
          )}
        </div>
        {(hasNewer || messageId !== null) && (
          <button type="button" className="btn small ghost" onClick={() => void jumpToLatest()} disabled={loadingNewer}>
            Jump to latest
          </button>
        )}
      </header>
      <Notice notice={notice} />
      {missing && (
        <div className="notice-ok ux2-transcript-notice" role="status" data-testid="admin-transcript-missing">
          That message is not in this part of the transcript. Showing the latest messages instead.
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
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
          const hidden = !!m.moderation?.hidden
          const isTarget = messageId !== null && m.id === messageId
          return (
            <div key={m.id}>
              {(!prev || !isSameDay(prev.createdAt, m.createdAt)) && (
                <div className="ux2-day" role="separator">
                  <span>{dayLabel(m.createdAt)}</span>
                </div>
              )}
              <article
                className={`t-msg${hidden ? ' is-hidden' : ''}${m.deleted ? ' is-deleted' : ''}${isTarget ? ' ux2-msg-focus' : ''}`}
                data-message-id={m.id}
                data-testid="admin-transcript-message"
              >
                <header className="t-msg-head">
                  <span className="t-author">{m.author?.displayName ?? 'Unknown'}</span>
                  <span className="muted-text">@{m.author?.username}</span>
                  <time className="muted-text ux2-msg-time" dateTime={new Date(m.createdAt).toISOString()} title={fmtDateTime(m.createdAt)}>
                    {formatTime(m.createdAt)}
                  </time>
                  {isTarget && <span className="ux2-tag">Flagged message</span>}
                  {hidden && <span className="hidden-tag" data-testid="admin-msg-hidden-tag">Hidden</span>}
                  {m.deleted && <span className="ux2-tag is-deleted" data-testid="admin-msg-deleted-tag">Deleted</span>}
                  {m.moderation?.status === 'flagged' && <span className="status-chip flag-open">Flagged</span>}
                </header>
                <div className="t-body">
                  {m.deleted ? (
                    <em className="muted-text">Message deleted</em>
                  ) : m.body ? (
                    renderMarkdown(m.body)
                  ) : m.attachment ? (
                    <em className="muted-text">Attachment: {m.attachment.name}</em>
                  ) : null}
                </div>
                {!m.deleted && (
                  <div className="t-actions">
                    {/* ---- v4:CLIENT-ADMIN ---- */}
                    <Guard allowed={!hideReason} reason={hideReason}>
                      <button type="button" className="btn small ghost" data-testid="admin-msg-hide" onClick={() => void toggleHidden(m)}>
                        {hidden ? 'Unhide' : 'Hide'}
                      </button>
                    </Guard>
                    <Guard allowed={!deleteReason} reason={deleteReason}>
                      <button type="button" className="btn small ghost danger" data-testid="admin-msg-delete" onClick={() => void remove(m)}>
                        Delete
                      </button>
                    </Guard>
                    {/* ---- end v4:CLIENT-ADMIN ---- */}
                  </div>
                )}
              </article>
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
    </div>
  )
}
