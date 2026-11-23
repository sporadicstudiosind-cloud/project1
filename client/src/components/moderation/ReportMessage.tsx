import { useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from '../../adminApi'
import { errorMessage } from '../../api'
import { IconButton } from '../Icon'
import { Modal } from '../Modal'
import { FlagIcon } from '../admin/shared'

const TOAST_MS = 2500

/** Hover-action button that reports a message to the moderators (non-own, non-deleted messages). */
export function ReportMessageButton({ conversationId, messageId }: { conversationId: number; messageId: number }) {
  const [open, setOpen] = useState(false)
  const [toast, setToast] = useState(false)

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(false), TOAST_MS)
    return () => window.clearTimeout(t)
  }, [toast])

  return (
    <>
      <IconButton label="Report message" testid="message-report" onClick={() => setOpen(true)}>
        <FlagIcon size={16} />
      </IconButton>
      {open &&
        createPortal(
          <ReportDialog
            conversationId={conversationId}
            messageId={messageId}
            onClose={() => setOpen(false)}
            onDone={() => {
              setOpen(false)
              setToast(true)
            }}
          />,
          document.body,
        )}
      {toast &&
        createPortal(
          <div className="toast" role="status" data-testid="report-toast">
            Reported. Thanks.
          </div>,
          document.body,
        )}
    </>
  )
}

function ReportDialog({
  conversationId,
  messageId,
  onClose,
  onDone,
}: {
  conversationId: number
  messageId: number
  onClose: () => void
  onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await adminApi.reportMessage(conversationId, messageId, reason.trim())
      onDone()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Report message" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted-text">
          Reports go to the moderators. The message stays visible until a moderator reviews it.
        </p>
        <label className="field">
          <span className="label">Reason (optional)</span>
          <textarea
            className="input"
            data-testid="report-reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="What's wrong with this message?"
          />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" data-testid="report-submit" disabled={busy}>
            {busy ? 'Sending...' : 'Submit report'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

