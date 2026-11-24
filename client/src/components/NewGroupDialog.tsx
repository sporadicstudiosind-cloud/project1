import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { useUserSearch } from '../hooks'
import type { PublicUser } from '../types'
import { Modal } from './Modal'
import { Avatar } from './Avatar'
import { UserResults } from './UserResults'
import { Icon } from './Icon'

const MAX_NAME = 60

export function NewGroupDialog({ onClose }: { onClose: () => void }) {
  const search = useUserSearch()
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<PublicUser[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const trimmed = name.trim()
  const nameError = trimmed.length > MAX_NAME ? `Keep the name to ${MAX_NAME} characters.` : null
  const hint = !trimmed ? 'Give the group a name.' : selected.length === 0 ? 'Add at least one member.' : nameError
  const canCreate = !hint && !busy
  const selectedIds = selected.map((u) => u.id)

  const toggle = (u: PublicUser) =>
    setSelected((prev) => (prev.some((p) => p.id === u.id) ? prev.filter((p) => p.id !== u.id) : [...prev, u]))

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCreate) return
    setBusy(true)
    setError(null)
    try {
      const { conversation } = await api.createGroup(trimmed, selectedIds)
      actions.upsertConversation(conversation)
      await actions.openConversation(conversation.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  // Backspace in an empty search removes the last chip, the usual token-field behaviour.
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !search.query && selected.length > 0) {
      setSelected((prev) => prev.slice(0, -1))
    }
  }

  return (
    <Modal title="New group" onClose={onClose}>
      <form className="stack" onSubmit={create}>
        <label className="field">
          <span className="label">Group name</span>
          <input
            className="input"
            data-testid="group-name-input"
            maxLength={MAX_NAME}
            autoFocus
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <div className="field">
          <span className="label" id="group-members-label">
            Members{selected.length > 0 ? ` (${selected.length} selected)` : ''}
          </span>
          {selected.length > 0 && (
            <ul className="chips" aria-labelledby="group-members-label">
              {selected.map((u) => (
                <li key={u.id} className="chip member-chip">
                  <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={20} />
                  <span>{u.displayName}</span>
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${u.displayName}`}
                    disabled={busy}
                    onClick={() => toggle(u)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={searchRef}
            className="input"
            data-testid="user-search-input"
            type="search"
            aria-label="Search people to add"
            placeholder="Search people to add"
            value={search.query}
            disabled={busy}
            onChange={(e) => search.setQuery(e.target.value)}
            onKeyDown={onSearchKey}
          />
          <UserResults
            query={search.query}
            results={search.results}
            loading={search.loading}
            selectedIds={selectedIds}
            onPick={toggle}
            inputRef={searchRef}
            multiple
          />
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-foot">
          {hint && !busy && <span className="field-hint modal-foot-hint">{hint}</span>}
          <button className="btn primary" type="submit" data-testid="group-create-submit" disabled={!canCreate}>
            {busy ? 'Creating...' : 'Create group'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
