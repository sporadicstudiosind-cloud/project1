import { useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { useUserSearch } from '../hooks'
import type { PublicUser } from '../types'
import { Modal } from './Modal'
import { UserResults } from './UserResults'

export function NewDmDialog({ onClose }: { onClose: () => void }) {
  const search = useUserSearch()
  const [error, setError] = useState<string | null>(null)

  const start = async (user: PublicUser) => {
    setError(null)
    try {
      const { conversation } = await api.createDm(user.id)
      actions.upsertConversation(conversation)
      await actions.openConversation(conversation.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <Modal title="New direct message" onClose={onClose}>
      <input
        className="input"
        data-testid="user-search-input"
        placeholder="Search people by name or username"
        autoFocus
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
      />
      <UserResults query={search.query} results={search.results} loading={search.loading} onPick={start} />
      {error && <div className="form-error">{error}</div>}
    </Modal>
  )
}
