import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { convAvatar, convTitle, sortConversations } from '../conv'
import { errorMessage } from '../api'
import { forwardMessage } from '../featureActions'
import { useAppState } from '../hooks'
import { Avatar } from './Avatar'
import { Modal } from './Modal'
import './features.css'

const MAX_TARGETS = 10

/** Pick conversations to forward one message to. Portaled so the hover strip's fade cannot hide it. */
export function ForwardDialog({ messageId, onClose }: { messageId: number; onClose: () => void }) {
  const state = useAppState()
  const me = state.me
  const convs = useMemo(() => sortConversations(Object.values(state.conversations)), [state.conversations])
  const [picked, setPicked] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!me) return null

  const toggle = (id: number) =>
    setPicked((cur) => {
      if (cur.includes(id)) return cur.filter((x) => x !== id)
      return cur.length >= MAX_TARGETS ? cur : [...cur, id]
    })

  const submit = async () => {
    if (picked.length === 0 || busy) return
    setBusy(true)
    setError(null)
    try {
      await forwardMessage(messageId, picked)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return createPortal(
    <Modal title="Forward message" onClose={onClose}>
      {convs.length === 0 && <p className="muted-text">You have no conversations to forward to.</p>}
      <div className="forward-list">
        {convs.map((c) => {
          const on = picked.includes(c.id)
          const avatar = convAvatar(c, me.id)
          const disabled = !on && picked.length >= MAX_TARGETS
          return (
            <label key={c.id} className={`forward-row${disabled ? ' disabled' : ''}`}>
              <input
                type="checkbox"
                data-testid="forward-target"
                data-conversation-id={c.id}
                checked={on}
                disabled={disabled}
                onChange={() => toggle(c.id)}
              />
              <Avatar name={avatar.name} color={avatar.color} url={avatar.url} size={28} />
              <span className="forward-name">{convTitle(c, me.id)}</span>
            </label>
          )
        })}
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="modal-foot">
        <button
          type="button"
          className="btn primary"
          data-testid="forward-submit"
          disabled={picked.length === 0 || busy}
          onClick={() => void submit()}
        >
          {picked.length > 0 ? `Forward to ${picked.length}` : 'Forward'}
        </button>
      </div>
    </Modal>,
    document.body,
  )
}
