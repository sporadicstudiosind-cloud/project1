import { useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { useAppState, useUserSearch } from '../hooks'
import type { Me } from '../types'
import { Avatar, PresenceDot } from './Avatar'
import { Modal } from './Modal'
import { UserResults } from './UserResults'

interface GroupSettingsProps {
  conversationId: number
  me: Me
  onClose: () => void
}

export function GroupSettings({ conversationId, me, onClose }: GroupSettingsProps) {
  const state = useAppState()
  const conv = state.conversations[conversationId]
  const [name, setName] = useState(conv?.name ?? '')
  const [topic, setTopic] = useState(conv?.topic ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const search = useUserSearch()

  if (!conv) return null

  const canManage = conv.myRole === 'owner' || conv.myRole === 'admin'
  const memberIds = conv.members.map((m) => m.id)

  // Runs a change, then re-reads the conversation for this viewer.
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await actions.fetchConversation(conversationId)
      return true
    } catch (err) {
      setError(errorMessage(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const saveName = () => {
    const value = name.trim()
    if (!value || value === conv.name) return
    void run(() => api.updateConversation(conversationId, { name: value }))
  }

  const saveTopic = () => {
    if (topic.trim() === conv.topic) return
    void run(() => api.updateConversation(conversationId, { topic: topic.trim() }))
  }

  const addMember = async (userId: number) => {
    if (await run(() => api.addMembers(conversationId, [userId]))) search.setQuery('')
  }

  const leave = async () => {
    if (!window.confirm('Leave this group?')) return
    setBusy(true)
    setError(null)
    try {
      await api.removeMember(conversationId, me.id)
      actions.removeConversation(conversationId)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Group settings" onClose={onClose}>
      {error && <div className="form-error">{error}</div>}

      <div className="section-title">Details</div>
      {canManage ? (
        <>
          <div className="field">
            <span className="label">Name</span>
            <div className="inline-form">
              <input
                className="input"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                className="btn"
                type="button"
                disabled={busy || !name.trim() || name.trim() === conv.name}
                onClick={saveName}
              >
                Save
              </button>
            </div>
          </div>
          <div className="field">
            <span className="label">Topic</span>
            <div className="inline-form">
              <textarea
                className="input"
                rows={2}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
              />
              <button className="btn" type="button" disabled={busy || topic.trim() === conv.topic} onClick={saveTopic}>
                Save
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="stack-tight">
          <div className="label">Name</div>
          <div>{conv.name}</div>
          {conv.topic && <div className="muted-text">{conv.topic}</div>}
        </div>
      )}

      <div className="section-title">Members · {conv.members.length}</div>
      <div className="member-list">
        {conv.members.map((m) => (
          <div key={m.id} className="member-row">
            <div className="avatar-wrap">
              <Avatar name={m.displayName} color={m.avatarColor} url={m.avatarUrl} size={34} />
              <PresenceDot user={m} />
            </div>
            <div className="result-text">
              <div className="result-name">
                {m.displayName}
                {m.id === me.id && <span className="muted-text"> (you)</span>}
                {m.userRole === 'admin' && <span className="admin-tag">Admin</span>}
              </div>
              <div className="muted-text">@{m.username}</div>
            </div>
            {m.role !== 'member' && <span className="badge-role">{m.role}</span>}
            {canManage && m.id !== me.id && m.role !== 'owner' && (
              <button
                className="btn ghost small"
                type="button"
                disabled={busy}
                onClick={() => void run(() => api.removeMember(conversationId, m.id))}
              >
                Remove
              </button>
            )}
          </div>
        ))}
      </div>

      {canManage && (
        <>
          <div className="section-title">Add people</div>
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
            excludeIds={memberIds}
            onPick={(u) => void addMember(u.id)}
          />
        </>
      )}

      <div className="modal-foot">
        <button className="btn danger" type="button" disabled={busy} onClick={() => void leave()}>
          Leave group
        </button>
      </div>
    </Modal>
  )
}
