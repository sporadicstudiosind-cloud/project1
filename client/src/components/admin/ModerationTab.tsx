import { useCallback, useEffect, useState } from 'react'
import { adminApi, type ReviewAction } from '../../adminApi'
import { onFlagEvent } from '../../modstate'
import type { Flag, FlagStatus } from '../../types'
import { Avatar } from '../Avatar'
import { fmtDateTime, Notice, Pager, SeverityChip, useLoader, useNotice } from './shared'

const PAGE_SIZE = 20
const FILTERS: { key: FlagStatus | 'all'; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'upheld', label: 'Upheld' },
  { key: 'dismissed', label: 'Dismissed' },
  { key: 'all', label: 'All' },
]

export function ModerationTab({ onOpenConversation }: { onOpenConversation: (conversationId: number) => void }) {
  const [status, setStatus] = useState<FlagStatus | 'all'>('open')
  const [page, setPage] = useState(1)
  const flags = useLoader(() => adminApi.flags(status, page), [status, page])
  const [rows, setRows] = useState<Flag[] | null>(null)
  const { notice, fail, setNotice } = useNotice()

  useEffect(() => {
    if (flags.data) setRows(flags.data.flags)
  }, [flags.data])

  // Live queue: a new flag arriving while this view is open refetches the current page.
  const reload = flags.reload
  useEffect(() => onFlagEvent(() => reload()), [reload])

  const review = useCallback(
    async (flag: Flag, action: ReviewAction) => {
      setNotice(null)
      try {
        const updated = await adminApi.reviewFlag(flag.id, action)
        setRows((cur) => {
          if (!cur) return cur
          // Drop the card when it no longer matches the active filter.
          if (status !== 'all' && updated.status !== status) return cur.filter((f) => f.id !== flag.id)
          return cur.map((f) => (f.id === flag.id ? { ...f, ...updated } : f))
        })
      } catch (err) {
        fail(err)
      }
    },
    [status, fail, setNotice],
  )

  return (
    <div className="admin-stack">
      <div className="chips" role="group" aria-label="Filter flags">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`filter-chip${status === f.key ? ' active' : ''}`}
            aria-pressed={status === f.key}
            onClick={() => {
              setStatus(f.key)
              setPage(1)
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      <Notice notice={notice} />
      {flags.error && <div className="form-error">{flags.error}</div>}
      {flags.loading && !rows && <p className="muted-text">Loading queue...</p>}
      {!flags.loading && rows && rows.length === 0 && <p className="muted-text">Nothing to review in this view.</p>}

      <div className="flag-list">
        {(rows ?? []).map((f) => (
          <FlagCard key={f.id} flag={f} onReview={(action) => review(f, action)} onOpenConversation={() => onOpenConversation(f.conversationId)} />
        ))}
      </div>

      <Pager page={page} total={flags.data?.total ?? 0} pageSize={PAGE_SIZE} onPage={setPage} />
    </div>
  )
}

export function sourceLabel(flag: Flag): string {
  if (flag.source === 'report') return flag.reporter ? `Reported by ${flag.reporter.displayName} (@${flag.reporter.username})` : 'User report'
  if (flag.source === 'admin') return 'Flagged by an admin'
  return flag.model ? `AI moderation · ${flag.model}` : 'AI moderation'
}

function FlagCard({
  flag,
  onReview,
  onOpenConversation,
}: {
  flag: Flag
  onReview: (action: ReviewAction) => Promise<void> | void
  onOpenConversation: () => void
}) {
  const [busy, setBusy] = useState(false)
  const open = flag.status === 'open'

  const act = async (action: ReviewAction) => {
    setBusy(true)
    try {
      await onReview(action)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className={`admin-flag-row flag-card sev-border-${flag.severity}`} data-testid="admin-flag-row" data-flag-id={flag.id}>
      <header className="flag-head">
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
        <span className="muted-text">{fmtDateTime(flag.createdAt)}</span>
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

      <blockquote className="flag-snapshot">{flag.body || <em className="muted-text">(no text captured)</em>}</blockquote>

      <footer className="flag-actions">
        <button type="button" className="btn small ghost" data-testid="admin-flag-open-conversation" onClick={onOpenConversation}>
          Open conversation
        </button>
        <div className="btn-row">
          {open && (
            <>
              <button type="button" className="btn small" data-testid="admin-flag-dismiss" disabled={busy} onClick={() => void act('dismiss')}>
                Dismiss
              </button>
              <button type="button" className="btn small danger" data-testid="admin-flag-uphold" disabled={busy} onClick={() => void act('uphold')}>
                Uphold
              </button>
            </>
          )}
        </div>
      </footer>
    </article>
  )
}

