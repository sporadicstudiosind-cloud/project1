import type { ReactNode } from 'react'
import { fmtDateTime, relativeTime, SeverityChip, StatusChip } from '../shared'
import type { AFlag } from './types'

export function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="an-section">
      <h3 className="an-h">{title}</h3>
      {note && <p className="an-note">{note}</p>}
      {children}
    </section>
  )
}

export function Loading({ error }: { error: string | null }) {
  if (error) return <div className="form-error" role="alert">{error}</div>
  return <div className="an-skel" aria-busy="true" aria-label="Loading analytics" />
}

export const when = (t: number | null) => (t ? relativeTime(t) : '—')
export const ago = (t: number | null) => (t ? fmtDateTime(t) : '—')

const catLabel = (c: string) => c.replace(/[_-]+/g, ' ')

/** Flag history. The excerpt is the flag-time snapshot (max 140 characters), never the live message. */
export function FlagList({ flags, showAuthor, onOpenConversation, onOpenUser }: {
  flags: AFlag[]
  showAuthor?: boolean
  onOpenConversation?: (id: number) => void
  onOpenUser?: (id: number) => void
}) {
  if (!flags.length) return <p className="an-empty">No flags on record.</p>
  return (
    <ul className="an-flags">
      {flags.map((f) => (
        <li key={f.id} className="an-flag">
          <div className="an-flag-top">
            <time dateTime={new Date(f.at).toISOString()} title={fmtDateTime(f.at)}>{fmtDateTime(f.at)}</time>
            <SeverityChip severity={f.severity} />
            <StatusChip tone={f.status === 'open' ? 'warning' : f.status === 'upheld' ? 'danger' : 'neutral'}>{f.status}</StatusChip>
            <span className="an-chip">{f.source === 'ai' ? 'AI scan' : f.source === 'report' ? 'User report' : 'Admin'}</span>
            {f.categories.map((c) => <span key={c} className="an-chip an-chip-cat">{catLabel(c)}</span>)}
          </div>
          <div className="an-flag-meta">
            {showAuthor && f.author && (
              onOpenUser
                ? <button type="button" className="an-link" onClick={() => onOpenUser(f.author!.id)}>{f.author.displayName ?? f.author.username}</button>
                : <span>{f.author.displayName ?? f.author.username}</span>
            )}
            {f.conversation && (
              <>
                {showAuthor && f.author ? ' in ' : 'in '}
                {onOpenConversation
                  ? <button type="button" className="an-link" onClick={() => onOpenConversation(f.conversation!.id)}>{f.conversation.name}</button>
                  : <span>{f.conversation.name}</span>}
              </>
            )}
          </div>
          {f.excerpt && <blockquote className="an-excerpt">{f.excerpt}</blockquote>}
        </li>
      ))}
    </ul>
  )
}
