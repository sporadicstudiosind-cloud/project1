import { Skeleton } from '../../ds'
import './screens.css'

export function SidebarSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="sc-sk-list" aria-busy="true" aria-label="Loading chats" data-testid="skeleton-sidebar">
      {Array.from({ length: rows }, (_, i) => (
        <div className="sc-sk-row" key={i}>
          <Skeleton circle width={40} height={40} />
          <div className="sc-sk-col">
            <Skeleton text width={`${55 + ((i * 17) % 30)}%`} />
            <Skeleton text width={`${35 + ((i * 23) % 40)}%`} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function MessagesSkeleton({ rows = 7 }: { rows?: number }) {
  return (
    <div className="sc-sk-msgs" aria-busy="true" aria-label="Loading messages" data-testid="skeleton-messages">
      {Array.from({ length: rows }, (_, i) => {
        const me = i % 3 === 1
        return (
          <div className={`sc-sk-msg${me ? ' sc-sk-msg--me' : ''}`} key={i}>
            {!me && <Skeleton circle width={32} height={32} />}
            <Skeleton width={`${28 + ((i * 29) % 36)}%`} height={me ? 36 : 44} className="sc-sk-bubble" />
          </div>
        )
      })}
    </div>
  )
}

export function AdminTableSkeleton({ rows = 8, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="sc-sk-table" aria-busy="true" aria-label="Loading table" data-testid="skeleton-table">
      <div className="sc-sk-tr sc-sk-tr--head" style={{ ['--cols' as string]: cols }}>
        {Array.from({ length: cols }, (_, c) => <Skeleton key={c} text width="50%" />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div className="sc-sk-tr" key={r} style={{ ['--cols' as string]: cols }}>
          {Array.from({ length: cols }, (_, c) => <Skeleton key={c} text width={`${40 + ((r * 13 + c * 19) % 50)}%`} />)}
        </div>
      ))}
    </div>
  )
}
