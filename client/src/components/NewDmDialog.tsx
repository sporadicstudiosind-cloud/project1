import { useRef, useState, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { useUserSearch } from '../hooks'
import type { PublicUser } from '../types'
import { Modal } from './Modal'
import { UserResults } from './UserResults'

export function NewDmDialog({ onClose }: { onClose: () => void }) {
  const search = useUserSearch()
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const start = async (user: PublicUser) => {
    if (starting) return
    setError(null)
    setStarting(true)
    try {
      const { conversation } = await api.createDm(user.id)
      actions.upsertConversation(conversation)
      await actions.openConversation(conversation.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setStarting(false)
    }
  }

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      const first = document.querySelector<HTMLElement>('[data-dm-results] [role="option"]')
      if (first) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <Modal title="New direct message" onClose={onClose}>
      <div className="people-picker" data-dm-results>
        <input
          ref={inputRef}
          className="input"
          data-testid="user-search-input"
          type="search"
          aria-label="Search people by name or username"
          placeholder="Search people by name or username"
          autoFocus
          disabled={starting}
          value={search.query}
          onChange={(e) => search.setQuery(e.target.value)}
          onKeyDown={onInputKey}
        />
        {search.query.trim() && <p className="field-hint">Press Down to move into the results, then Enter to start the chat.</p>}
        <UserResults
          query={search.query}
          results={search.results}
          loading={search.loading}
          onPick={start}
          inputRef={inputRef}
        />
        {starting && (
          <p className="field-hint" role="status">
            Opening conversation...
          </p>
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}
