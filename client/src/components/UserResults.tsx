import { useId, type KeyboardEvent, type RefObject } from 'react'
import type { PublicUser } from '../types'
import { EmptyState, Skeleton } from '../ui'
import { Avatar } from './Avatar'
import { Icon } from './Icon'

interface UserResultsProps {
  query: string
  results: PublicUser[]
  loading: boolean
  selectedIds?: number[]
  excludeIds?: number[]
  onPick: (user: PublicUser) => void
  /** Where ArrowUp from the first option returns focus (the dialog's search box). */
  inputRef?: RefObject<HTMLInputElement | null>
  /** Set for multi-select pickers (groups): options stay open and toggle. */
  multiple?: boolean
}

/**
 * People search results as a listbox. Focus moves with Up and Down (from the search box, Down
 * enters the list); Enter or Space picks an option. Clicks work as before.
 */
export function UserResults({
  query,
  results,
  loading,
  selectedIds = [],
  excludeIds = [],
  onPick,
  inputRef,
  multiple = false,
}: UserResultsProps) {
  const listId = useId()
  const visible = results.filter((u) => !excludeIds.includes(u.id))

  const suggesting = !query.trim()
  if (suggesting && !loading && visible.length === 0) {
    return <EmptyState icon={<Icon name="users" size={22} />} title="Find people" body="Search by display name or username." />
  }

  if (visible.length === 0 && loading) {
    return (
      <div className="result-skeleton" aria-busy="true" aria-label="Searching">
        {[0, 1, 2].map((i) => (
          <div key={i} className="result-item result-item--static">
            <Skeleton w={34} h={34} radius="50%" />
            <div className="result-text">
              <Skeleton w="55%" h={12} />
              <Skeleton w="30%" h={10} />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (visible.length === 0) {
    return <EmptyState title="No people found" body="Check the spelling, or try a username." />
  }

  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'))
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      items[Math.min(items.length - 1, i + 1)]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (i <= 0) inputRef?.current?.focus()
      else items[i - 1]?.focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      items[0]?.focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      items[items.length - 1]?.focus()
    }
  }

  return (
    <>
    {suggesting && <div className="field-hint result-suggest-h" data-testid="suggested-heading">Suggested</div>}
    <div
      id={listId}
      role="listbox"
      aria-label={suggesting ? 'Suggested people' : 'People'}
      aria-multiselectable={multiple || undefined}
      className="result-list"
      onKeyDown={move}
    >
      {visible.map((u) => {
        const selected = selectedIds.includes(u.id)
        return (
          <div
            key={u.id}
            role="option"
            aria-selected={selected}
            tabIndex={-1}
            className={`result-item${selected ? ' selected' : ''}`}
            data-testid="user-search-result"
            data-user-id={u.id}
            onClick={() => onPick(u)}
            onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onPick(u)
              }
            }}
          >
            <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={34} />
            <div className="result-text">
              <div className="result-name">{u.displayName}</div>
              <div className="result-sub">@{u.username}</div>
            </div>
            {selected && (
              <span className="result-check" aria-hidden="true">
                <Icon name="check" size={14} />
              </span>
            )}
          </div>
        )
      })}
    </div>
    </>
  )
}
