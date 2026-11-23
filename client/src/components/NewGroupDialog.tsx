import { useState, type FormEvent } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { useUserSearch } from '../hooks'
import type { PublicUser } from '../types'
import { Modal } from './Modal'
import { UserResults } from './UserResults'

export function NewGroupDialog({ onClose }: { onClose: () => void }) {
  const search = useUserSearch()
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<PublicUser[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const trimmed = name.trim()
  const canCreate = trimmed.length > 0 && trimmed.length <= 60 && selected.length > 0 && !busy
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

  return (
    <Modal title="New group" onClose={onClose}>
      <form className="stack" onSubmit={create}>
        <label className="field">
          <span className="label">Group name</span>
          <input
            className="input"
            data-testid="group-name-input"
            maxLength={60}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <div className="field">
          <span className="label">Members</span>
          {selected.length > 0 && (
            <div className="chips">
              {selected.map((u) => (
                <span key={u.id} className="chip">
                  {u.displayName}
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${u.displayName}`}
                    onClick={() => toggle(u)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            className="input"
            data-testid="user-search-input"
            placeholder="Search people to add"
            value={search.query}
            onChange={(e) => search.setQuery(e.target.value)}
          />
          <UserResults
            query={search.query}
            results={search.results}
            loading={search.loading}
            selectedIds={selectedIds}
            onPick={toggle}
          />
        </div>

        {error && <div className="form-error">{error}</div>}
        <div className="modal-foot">
          <button className="btn primary" type="submit" data-testid="group-create-submit" disabled={!canCreate}>
            {busy ? 'Creating...' : 'Create group'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
