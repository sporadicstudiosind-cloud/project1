import { useEffect, useState } from 'react'
import { adminApi } from '../../adminApi'
import { errorMessage } from '../../api'
import { formatTime } from '../../format'
import { renderMarkdown } from '../../markdown'
import type { AdminConversation, Message } from '../../types'
import { fmtDateTime, Notice, Pager, useLoader, useNotice } from './shared'

const PAGE_SIZE = 30
const MSG_PAGE = 50

export function ConversationsTab({ focusId, onFocusConsumed }: { focusId: number | null; onFocusConsumed: () => void }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<number | null>(focusId)
  const list = useLoader(() => adminApi.conversations(q, page), [q, page])

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(input.trim())
      setPage(1)
    }, 250)
    return () => window.clearTimeout(t)
  }, [input])

  // Jumping here from the moderation queue selects that conversation.
  useEffect(() => {
    if (focusId === null) return
    setSelectedId(focusId)
    onFocusConsumed()
  }, [focusId, onFocusConsumed])

  const selected = list.data?.conversations.find((c) => c.id === selectedId) ?? null

  return (
    <div className="admin-split">
      <div className="admin-split-list">
        <input
          className="input"
          type="search"
          placeholder="Search conversations"
          aria-label="Search conversations"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        {list.error && <div className="form-error">{list.error}</div>}
        <ul className="conv-admin-list">
          {(list.data?.conversations ?? []).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={`conv-admin-row${c.id === selectedId ? ' active' : ''}`}
                data-testid="admin-conversation-row"
                onClick={() => setSelectedId(c.id)}
              >
                <span className="conv-admin-title">
                  {c.name ?? (c.type === 'dm' ? c.members.map((m) => m.displayName).join(' & ') : 'Group')}
                </span>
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
        {selectedId === null ? (
          <p className="muted-text">Select a conversation to read its transcript.</p>
        ) : (
          <Transcript key={selectedId} conversationId={selectedId} summary={selected} />
        )}
      </div>
    </div>
  )
}

function Transcript({ conversationId, summary }: { conversationId: number; summary: AdminConversation | null }) {
  const [messages, setMessages] = useState<Message[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { notice, ok, fail, setNotice } = useNotice()

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    adminApi
      .conversationMessages(conversationId, { limit: MSG_PAGE })
      .then((res) => {
        if (cancelled) return
        setMessages(res.messages)
        setHasMore(res.hasMore)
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
  }, [conversationId])

  const loadOlder = async () => {
    const first = messages[0]
    if (!first) return
    setLoadingOlder(true)
    try {
      const res = await adminApi.conversationMessages(conversationId, { before: first.id, limit: MSG_PAGE })
      setMessages((cur) => {
        const seen = new Set(cur.map((m) => m.id))
        return [...res.messages.filter((m) => !seen.has(m.id)), ...cur]
      })
      setHasMore(res.hasMore)
    } catch (err) {
      fail(err)
    } finally {
      setLoadingOlder(false)
    }
  }

  const patchMessage = (id: number, change: (m: Message) => Message) =>
    setMessages((cur) => cur.map((m) => (m.id === id ? change(m) : m)))

  const toggleHidden = async (m: Message) => {
    const hidden = !m.moderation?.hidden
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
    if (!window.confirm('Delete this message for everyone? This is logged.')) return
    setNotice(null)
    try {
      await adminApi.deleteMessage(m.id)
      patchMessage(m.id, (x) => ({ ...x, body: '', attachment: null, deleted: true, reactions: [] }))
      ok('Message deleted')
    } catch (err) {
      fail(err)
    }
  }

  const title = summary
    ? summary.name ?? (summary.type === 'dm' ? summary.members.map((x) => x.displayName).join(' & ') : 'Group')
    : `Conversation #${conversationId}`

  return (
    <div className="transcript">
      <header className="transcript-head">
        <div>
          <h3>{title}</h3>
          {summary && (
            <span className="muted-text">
              {summary.type === 'dm' ? 'Direct message' : 'Group'} · {summary.memberCount} members:{' '}
              {summary.members.map((m) => `@${m.username}`).join(', ')}
            </span>
          )}
        </div>
      </header>
      <Notice notice={notice} />
      {error && <div className="form-error">{error}</div>}
      {loading && <p className="muted-text">Loading transcript...</p>}

      <div className="transcript-list" data-testid="admin-transcript">
        {hasMore && (
          <div className="transcript-more">
            <button type="button" className="btn small" disabled={loadingOlder} onClick={() => void loadOlder()}>
              {loadingOlder ? 'Loading...' : 'Load older messages'}
            </button>
          </div>
        )}
        {messages.map((m) => {
          const hidden = !!m.moderation?.hidden
          return (
            <article key={m.id} className={`t-msg${hidden ? ' is-hidden' : ''}${m.deleted ? ' is-deleted' : ''}`} data-message-id={m.id} data-testid="admin-transcript-message">
              <header className="t-msg-head">
                <span className="t-author">{m.author?.displayName ?? 'Unknown'}</span>
                <span className="muted-text">@{m.author?.username}</span>
                <span className="muted-text">{formatTime(m.createdAt)}</span>
                {hidden && <span className="hidden-tag">Hidden</span>}
                {m.moderation?.status === 'flagged' && <span className="status-chip flag-open">Flagged</span>}
              </header>
              <div className="t-body">
                {m.deleted ? <em className="muted-text">Message deleted</em> : m.body ? renderMarkdown(m.body) : m.attachment ? <em className="muted-text">Attachment: {m.attachment.name}</em> : null}
              </div>
              {!m.deleted && (
                <div className="t-actions">
                  <button type="button" className="btn small ghost" data-testid="admin-msg-hide" onClick={() => void toggleHidden(m)}>
                    {hidden ? 'Unhide' : 'Hide'}
                  </button>
                  <button type="button" className="btn small ghost danger" data-testid="admin-msg-delete" onClick={() => void remove(m)}>
                    Delete
                  </button>
                </div>
              )}
            </article>
          )
        })}
        {!loading && messages.length === 0 && !error && <p className="muted-text table-empty">No messages yet.</p>}
      </div>
    </div>
  )
}
