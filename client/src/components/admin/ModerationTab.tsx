import { useCallback, useEffect, useRef, useState } from 'react'
import { adminApi, adminUx2Api, type ReviewAction } from '../../adminApi'
import { errorMessage } from '../../api'
import { onFlagEvent } from '../../modstate'
import type { Flag, FlagSource, FlagStatus, Severity } from '../../types'
import { confirmDialog, toast } from '../../ui'
import { Avatar } from '../Avatar'
import { fmtDateTime, Pager, SeverityChip, useLoader } from './shared'
import { isTypingOrModified } from './ux2/keyboard'
import { requestTranscriptFocus } from './ux2/transcriptFocus'
import './ux2/ux2.css'
import { NameFlagExtras } from './NameHolds' // ---- name holds ----

const PAGE_SIZE = 20

const STATUS_FILTERS: { key: FlagStatus | 'all'; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'upheld', label: 'Upheld' },
  { key: 'dismissed', label: 'Dismissed' },
  { key: 'all', label: 'All' },
]
const SOURCE_FILTERS: { key: FlagSource | 'all'; label: string }[] = [
  { key: 'all', label: 'Any source' },
  { key: 'ai', label: 'AI' },
  { key: 'report', label: 'User reports' },
  { key: 'admin', label: 'Admin' },
]
const SEVERITY_FILTERS: { key: Severity | 'all'; label: string }[] = [
  { key: 'all', label: 'Any severity' },
  { key: 'high', label: 'High' },
  { key: 'medium', label: 'Medium' },
  { key: 'low', label: 'Low' },
]
const CATEGORY_FILTERS: { key: string; label: string }[] = [
  { key: 'all', label: 'Any category' },
  { key: 'harassment', label: 'Harassment' },
  { key: 'hate', label: 'Hate' },
  { key: 'threats_violence', label: 'Threats' },
  { key: 'sexual_minors', label: 'Minors' },
  { key: 'sexual_explicit', label: 'Explicit' },
  { key: 'self_harm', label: 'Self-harm' },
  { key: 'spam_scam', label: 'Spam / scam' },
  { key: 'academic_dishonesty', label: 'Cheating (tests / schoolwork)' },
  { key: 'doxxing_privacy', label: 'Privacy' },
  { key: 'illegal_goods', label: 'Illegal goods' },
]

/** `onOpenConversation` is omitted when the account cannot open Conversations: "Open in context" is then not rendered. */
export function ModerationTab({ onOpenConversation }: { onOpenConversation?: (conversationId: number) => void }) {
  const [status, setStatus] = useState<FlagStatus | 'all'>('open')
  const [source, setSource] = useState<FlagSource | 'all'>('all')
  const [severity, setSeverity] = useState<Severity | 'all'>('all')
  const [category, setCategory] = useState<string>('all')
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState<Flag[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(() => new Set())
  const [cursor, setCursor] = useState(0)
  const [pending, setPending] = useState<Set<number>>(() => new Set())
  const listRef = useRef<HTMLDivElement>(null)
  // Set while a confirmation is open so a stray key cannot start a second action.
  const busyRef = useRef(false)

  const flags = useLoader(
    () => adminUx2Api.flagsQuery({ status, source, severity, category: category === 'all' ? undefined : category, page }),
    [status, source, severity, category, page],
  )
  const stats = useLoader(() => adminApi.stats(), [])
  const openCount = stats.data?.openFlags

  // Mirror the server page into local rows. The client-side match keeps the filters honest
  // even on a page the server did not filter.
  useEffect(() => {
    if (!flags.data) return
    setRows(flags.data.flags.filter((f) => matchesLocal(f, { source, severity, category })))
  }, [flags.data, source, severity, category])

  // Live queue: a new flag arriving while this view is open refetches the page and the count.
  const reloadFlags = flags.reload
  const reloadStats = stats.reload
  useEffect(
    () =>
      onFlagEvent(() => {
        reloadFlags()
        reloadStats()
      }),
    [reloadFlags, reloadStats],
  )

  // Filters and paging start a fresh selection.
  useEffect(() => {
    setPicked(new Set())
    setCursor(0)
  }, [status, source, severity, category, page])

  // Keep the cursor inside the list when rows shrink.
  useEffect(() => {
    if (!rows) return
    setCursor((c) => Math.min(c, Math.max(0, rows.length - 1)))
  }, [rows])

  // Keep the cursor row visible.
  useEffect(() => {
    const el = listRef.current?.querySelectorAll<HTMLElement>('.flag-card')[cursor]
    el?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  /** Puts an updated flag where it belongs: dropped when it leaves the active filter. */
  const applyUpdated = useCallback(
    (updated: Flag) => {
      const leaves = status !== 'all' && updated.status !== status
      setRows((cur) => {
        if (!cur) return cur
        return leaves ? cur.filter((f) => f.id !== updated.id) : cur.map((f) => (f.id === updated.id ? { ...f, ...updated } : f))
      })
      if (leaves) {
        setPicked((cur) => {
          if (!cur.has(updated.id)) return cur
          const next = new Set(cur)
          next.delete(updated.id)
          return next
        })
      }
    },
    [status],
  )

  const markPending = (ids: number[], on: boolean) =>
    setPending((cur) => {
      const next = new Set(cur)
      for (const id of ids) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })

  /** One action at a time: the guard blocks key repeats and double clicks while a request or confirm is open. */
  const guarded = async (fn: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      await fn()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      busyRef.current = false
    }
  }

  const uphold = (flag: Flag) => {
    if (flag.status !== 'open') return
    void guarded(async () => {
      const yes = await confirmDialog({
        title: 'Uphold this flag?',
        body: 'The message is hidden and its author gets a strike.',
        confirmLabel: 'Uphold',
        danger: true,
      })
      if (!yes) return
      markPending([flag.id], true)
      try {
        applyUpdated(await adminApi.reviewFlag(flag.id, 'uphold'))
        reloadStats()
        toast.success('Flag upheld')
      } finally {
        markPending([flag.id], false)
      }
    })
  }

  const decide = (flag: Flag, action: ReviewAction) => {
    if (flag.status !== 'open') return
    void guarded(async () => {
      markPending([flag.id], true)
      try {
        applyUpdated(await adminApi.reviewFlag(flag.id, action))
        reloadStats()
        toast.success(action === 'dismiss' ? 'Flag dismissed' : 'Flag upheld')
      } finally {
        markPending([flag.id], false)
      }
    })
  }

  const reopen = (flag: Flag) =>
    void guarded(async () => {
      markPending([flag.id], true)
      try {
        applyUpdated(await adminUx2Api.reopenFlag(flag.id))
        reloadStats()
        toast.success('Flag reopened')
      } finally {
        markPending([flag.id], false)
      }
    })

  const openContext = (flag: Flag) => {
    if (!onOpenConversation) return
    requestTranscriptFocus(flag.conversationId, flag.messageId)
    onOpenConversation(flag.conversationId)
  }

  const togglePick = (id: number) =>
    setPicked((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const list = rows ?? []
  const visiblePicked = list.filter((f) => picked.has(f.id)).length
  const openPicked = list.filter((f) => picked.has(f.id) && f.status === 'open')
  const allPicked = list.length > 0 && list.every((f) => picked.has(f.id))

  const bulkReview = (action: ReviewAction) => {
    const ids = openPicked.map((f) => f.id)
    if (ids.length === 0) return
    const count = `${ids.length} flag${ids.length === 1 ? '' : 's'}`
    void guarded(async () => {
      if (action === 'uphold') {
        const yes = await confirmDialog({
          title: `Uphold ${count}?`,
          body: 'Each flagged message is hidden and its author gets a strike.',
          confirmLabel: 'Uphold all',
          danger: true,
        })
        if (!yes) return
      }
      markPending(ids, true)
      try {
        const res = await adminUx2Api.bulkReviewFlags(ids, action)
        for (const f of res.flags ?? []) applyUpdated(f)
        setPicked(new Set())
        flags.reload()
        reloadStats()
        toast.success(`${action === 'uphold' ? 'Upheld' : 'Dismissed'} ${count}`)
      } finally {
        markPending(ids, false)
      }
    })
  }

  // Keyboard triage: J/K move, X selects, U upholds, D dismisses, O opens the message in context.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingOrModified(e) || busyRef.current) return
      const cur = list[cursor]
      switch (e.key.toLowerCase()) {
        case 'j':
          e.preventDefault()
          setCursor((c) => Math.min(c + 1, Math.max(0, list.length - 1)))
          break
        case 'k':
          e.preventDefault()
          setCursor((c) => Math.max(c - 1, 0))
          break
        case 'x':
          if (cur) togglePick(cur.id)
          break
        case 'u':
          if (cur) {
            e.preventDefault()
            uphold(cur)
          }
          break
        case 'd':
          if (cur) decide(cur, 'dismiss')
          break
        case 'o':
          if (cur) openContext(cur)
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // The handler reads the latest rows and cursor; it is rebuilt when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, cursor, status])

  return (
    <div className="admin-stack">
      <div className="admin-toolbar">
        <div className="chips" role="group" aria-label="Filter flags by status">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={`filter-chip${status === f.key ? ' active' : ''}`}
              aria-pressed={status === f.key}
              data-testid={`admin-flag-filter-status-${f.key}`}
              onClick={() => {
                setStatus(f.key)
                setPage(1)
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
        <span className="ux2-queue-count" data-testid="admin-queue-count" aria-live="polite">
          Open queue: <strong>{openCount === undefined ? '…' : openCount.toLocaleString()}</strong>
        </span>
      </div>

      <div className="ux2-filter-grid">
        <label className="field">
          <span className="label">Source</span>
          <div className="ux2-chip-row" role="group" aria-label="Filter flags by source">
            {SOURCE_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`filter-chip${source === f.key ? ' active' : ''}`}
                aria-pressed={source === f.key}
                data-testid={`admin-flag-filter-source-${f.key}`}
                onClick={() => {
                  setSource(f.key)
                  setPage(1)
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </label>
        <div className="field">
          <span className="label">Severity</span>
          <div className="ux2-chip-row" role="group" aria-label="Filter flags by severity">
            {SEVERITY_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`filter-chip${severity === f.key ? ' active' : ''}`}
                aria-pressed={severity === f.key}
                data-testid={`admin-flag-filter-severity-${f.key}`}
                onClick={() => {
                  setSeverity(f.key)
                  setPage(1)
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="label">Category</span>
          <div className="ux2-chip-row" role="group" aria-label="Filter flags by category">
            {CATEGORY_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`filter-chip${category === f.key ? ' active' : ''}`}
                aria-pressed={category === f.key}
                data-testid={`admin-flag-filter-category-${f.key}`}
                onClick={() => {
                  setCategory(f.key)
                  setPage(1)
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {visiblePicked > 0 && (
        <div className="ux2-bulkbar" role="region" aria-label="Bulk review" data-testid="admin-flag-bulk-bar">
          <span className="ux2-bulkbar-count" data-testid="admin-flag-bulk-count">
            {visiblePicked} selected{openPicked.length !== visiblePicked ? ` (${openPicked.length} open)` : ''}
          </span>
          <button type="button" className="btn small" data-testid="admin-bulk-dismiss" disabled={openPicked.length === 0} onClick={() => bulkReview('dismiss')}>
            Dismiss selected
          </button>
          <button type="button" className="btn small danger" data-testid="admin-bulk-uphold" disabled={openPicked.length === 0} onClick={() => bulkReview('uphold')}>
            Uphold selected
          </button>
          <button type="button" className="btn small ghost" onClick={() => setPicked(new Set())}>
            Clear
          </button>
        </div>
      )}

      <div className="ux2-hints" aria-label="Keyboard shortcuts" data-testid="admin-flag-keys">
        <span>
          <kbd>J</kbd>
          <kbd>K</kbd> move
        </span>
        <span>
          <kbd>X</kbd> select
        </span>
        <span>
          <kbd>U</kbd> uphold
        </span>
        <span>
          <kbd>D</kbd> dismiss
        </span>
        {onOpenConversation && (
          <span>
            <kbd>O</kbd> open in context
          </span>
        )}
      </div>

      {flags.error && <div className="form-error">{flags.error}</div>}
      {flags.loading && !rows && <p className="muted-text">Loading queue...</p>}
      {!flags.loading && rows && rows.length === 0 && <p className="muted-text">Nothing to review in this view.</p>}

      {list.length > 0 && (
        <label className="ux2-flag-select" style={{ alignSelf: 'flex-start' }}>
          <input
            type="checkbox"
            data-testid="admin-flag-select-all"
            checked={allPicked}
            onChange={() => setPicked(allPicked ? new Set() : new Set(list.map((f) => f.id)))}
          />{' '}
          <span className="muted-text">Select all on this page</span>
        </label>
      )}

      <div className="flag-list" ref={listRef}>
        {list.map((f, i) => (
          <FlagCard
            key={f.id}
            flag={f}
            cursor={i === cursor}
            selected={picked.has(f.id)}
            busy={pending.has(f.id)}
            onPick={() => togglePick(f.id)}
            onUphold={() => uphold(f)}
            onDismiss={() => decide(f, 'dismiss')}
            onReopen={() => reopen(f)}
            onReviewed={() => flags.reload()}
            onOpenConversation={onOpenConversation ? () => openContext(f) : undefined}
          />
        ))}
      </div>

      <Pager page={page} total={flags.data?.total ?? 0} pageSize={PAGE_SIZE} onPage={setPage} />
    </div>
  )
}

/** Mirrors the server-side filters so a page the server did not filter still matches. */
function matchesLocal(f: Flag, q: { source: FlagSource | 'all'; severity: Severity | 'all'; category: string }): boolean {
  if (q.source !== 'all' && f.source !== q.source) return false
  if (q.severity !== 'all' && f.severity !== q.severity) return false
  if (q.category !== 'all' && !f.categories.includes(q.category)) return false
  return true
}

export function sourceLabel(flag: Flag): string {
  if (flag.source === 'report') return flag.reporter ? `Reported by ${flag.reporter.displayName} (@${flag.reporter.username})` : 'User report'
  if (flag.source === 'admin') return 'Flagged by an admin'
  return flag.model ? `AI moderation · ${flag.model}` : 'AI moderation'
}

function FlagCard({
  flag,
  cursor,
  selected,
  busy,
  onPick,
  onUphold,
  onDismiss,
  onReopen,
  onOpenConversation,
  onReviewed = () => undefined,
}: {
  flag: Flag
  cursor: boolean
  selected: boolean
  busy: boolean
  onPick: () => void
  onUphold: () => void
  onDismiss: () => void
  onReopen: () => void
  onOpenConversation?: () => void
  onReviewed?: () => void
}) {
  const open = flag.status === 'open'

  return (
    <article
      className={`admin-flag-row flag-card sev-border-${flag.severity}${cursor ? ' ux2-cursor' : ''}`}
      data-testid="admin-flag-row"
      data-flag-id={flag.id}
      aria-current={cursor ? 'true' : undefined}
    >
      <header className="flag-head">
        <label className="ux2-flag-select" aria-label={`Select flag from @${flag.user.username}`}>
          <input type="checkbox" data-testid="admin-flag-select" checked={selected} onChange={onPick} />
        </label>
        <Avatar name={flag.user.displayName} color={flag.user.avatarColor} url={flag.user.avatarUrl} size={36} />
        <div className="flag-who">
          <span className="user-name">{flag.user.displayName}</span>
          <span className="muted-text">@{flag.user.username}</span>
        </div>
        <div className="flag-chips">
          <SeverityChip severity={flag.severity} />
          <span className={`status-chip flag-${flag.status}`}>{flag.status}</span>
          {flag.messageHidden && <span className="hidden-tag">Hidden</span>}
        </div>
      </header>

      <div className="flag-meta">
        <span>{sourceLabel(flag)}</span>
        <span className="muted-text">
          {fmtDateTime(flag.createdAt)}
          {!open && flag.reviewedAt ? ` · reviewed ${fmtDateTime(flag.reviewedAt)}` : ''}
        </span>
      </div>

      {flag.categories.length > 0 && (
        <div className="chips">
          {flag.categories.map((c) => (
            <span key={c} className="chip category-chip">
              {c.replace(/_/g, ' ')}
            </span>
          ))}
        </div>
      )}

      {flag.reason && <p className="flag-reason">{flag.reason}</p>}
      <NameFlagExtras flag={flag} onDone={onReviewed} />

      <blockquote className="flag-snapshot">{flag.body || <em className="muted-text">(no text captured)</em>}</blockquote>

      <footer className="flag-actions">
        {onOpenConversation ? (
          <button type="button" className="btn small ghost" data-testid="admin-flag-open-conversation" onClick={onOpenConversation}>
            Open in context
          </button>
        ) : <span />}
        <div className="btn-row">
          {open ? (
            <>
              <button type="button" className="btn small" data-testid="admin-flag-dismiss" disabled={busy} onClick={onDismiss}>
                Dismiss
              </button>
              <button type="button" className="btn small danger" data-testid="admin-flag-uphold" disabled={busy} onClick={onUphold}>
                Uphold
              </button>
            </>
          ) : (
            <button type="button" className="btn small" data-testid="admin-flag-reopen" disabled={busy} onClick={onReopen}>
              Reopen
            </button>
          )}
        </div>
      </footer>
    </article>
  )
}
