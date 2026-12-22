import { fmtDateTime, SeverityChip, StatusChip, useLoader } from '../shared'
import { Tile } from '../analytics/charts'
import { Loading, Section } from '../analytics/parts'
import { humanKey } from '../ux2/auditFormat'
import { convApi, type ConvAuditEntry } from './api'

const SOURCE: Record<string, string> = { ai: 'AI scan', report: 'User report', admin: 'Staff' }

function auditLine(e: ConvAuditEntry): string {
  const d = e.details ?? {}
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
  switch (e.action) {
    case 'view_conversation': return `Opened the ${s('tab') || 'transcript'}${s('reason') ? `: ${s('reason')}` : ''}`
    case 'message.hide': return `Hid message #${e.targetId}`
    case 'message.unhide': return `Unhid message #${e.targetId}`
    case 'message.delete': return `Deleted message #${e.targetId}`
    case 'conversation.rename': return `Renamed from “${s('from')}” to “${s('to')}”`
    case 'conversation.slow_mode': return `Set slow mode from ${String(d.from ?? 0)}s to ${String(d.to ?? 0)}s`
    case 'conversation.photo_clear': return 'Cleared the group photo'
    case 'conversation.member_add': return `Added @${s('username') || d.userId} to the group`
    case 'conversation.member_remove': return `Removed @${s('username') || d.userId} from the group${s('reason') ? `: ${s('reason')}` : ''}`
    case 'analytics.view': return 'Viewed analytics'
    default: return humanKey(e.action)
  }
}

/** Every flag on this conversation (open and resolved) plus the staff actions recorded against it. */
export function ModerationPane({ conversationId, reason, onJump, onOpenUser }: { conversationId: number; reason?: string; onJump: (messageId: number) => void; onOpenUser?: (id: number) => void }) {
  const { data, error } = useLoader(() => convApi.moderation(conversationId, reason), [conversationId, reason])
  if (!data) return <Loading error={error} />
  return (
    <div className="an-view" data-testid="admin-conversation-moderation">
      <div className="an-tiles an-tiles-sm">
        <Tile label="Open" value={data.counts.open} />
        <Tile label="Upheld" value={data.counts.upheld} />
        <Tile label="Dismissed" value={data.counts.dismissed} />
        <Tile label="All flags" value={data.counts.total} />
      </div>
      <Section title="Flags" note={data.flags.length < data.counts.total ? `Newest ${data.flags.length} of ${data.counts.total}.` : undefined}>
        {data.flags.length === 0 ? <p className="an-empty">No flags on this conversation.</p> : (
          <ul className="an-flags">
            {data.flags.map((f) => (
              <li key={f.id} className="an-flag" data-testid="admin-conversation-flag">
                <div className="an-flag-top">
                  <time dateTime={new Date(f.createdAt).toISOString()}>{fmtDateTime(f.createdAt)}</time>
                  <SeverityChip severity={f.severity} />
                  <StatusChip tone={f.status === 'open' ? 'warning' : f.status === 'upheld' ? 'danger' : 'neutral'}>{f.status}</StatusChip>
                  <span className="an-chip">{SOURCE[f.source] ?? f.source}</span>
                  {f.categories.map((c) => <span key={c} className="an-chip an-chip-cat">{c.replace(/[_-]+/g, ' ')}</span>)}
                  {f.messageHidden && <span className="hidden-tag">Message hidden</span>}
                  {f.messageDeleted && <span className="ux2-tag is-deleted">Message deleted</span>}
                </div>
                <div className="an-flag-meta">
                  {f.author && (onOpenUser
                    ? <button type="button" className="an-link" onClick={() => onOpenUser(f.author!.id)}>{f.author.displayName ?? f.author.username}</button>
                    : <span>{f.author.displayName ?? f.author.username}</span>)}
                  {f.reporter && <span> · reported by @{f.reporter.username}</span>}
                  {f.reviewer && <span> · reviewed by {f.reviewer}{f.reviewedAt ? ` ${fmtDateTime(f.reviewedAt)}` : ''}</span>}
                </div>
                {f.body && <blockquote className="an-excerpt">{f.body}</blockquote>}
                {f.reason && <p className="an-note">Reason: {f.reason}</p>}
                {f.messageId && (
                  <div>
                    <button type="button" className="btn small" data-testid="admin-conversation-flag-open" onClick={() => onJump(f.messageId!)}>
                      Show in transcript
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {/* Only with view_audit (the server sends audit: null otherwise): no section, no hint. */}
      {data.audit !== null && (
      <Section title="Staff activity" note="Views, message actions and settings changes for this conversation, newest first.">
        {data.audit.length === 0 ? (
          <p className="an-empty">No staff activity recorded.</p>
        ) : (
          <div className="table-wrap">
            <table className="admin-table">
              <caption className="sr-only">Staff activity on this conversation</caption>
              <thead><tr><th scope="col">When</th><th scope="col">Staff</th><th scope="col">What</th><th scope="col" className="hide-sm">Action</th></tr></thead>
              <tbody>
                {data.audit.map((e) => (
                  <tr key={e.id}>
                    <td className="nowrap">{fmtDateTime(e.createdAt)}</td>
                    <td>{e.admin?.displayName ?? 'System'}</td>
                    <td>{auditLine(e)}</td>
                    <td className="hide-sm"><code className="audit-action">{e.action}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      )}
    </div>
  )
}
