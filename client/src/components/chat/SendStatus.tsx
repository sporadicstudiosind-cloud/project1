import { actions } from '../../actions'
import type { Message } from '../../types'
import './composer.css'

/**
 * Status line for an optimistic message: "Sending..." while the server has not confirmed it, or the reason it
 * failed with Retry and Discard. Renders nothing for confirmed messages. Message rendering places it under the bubble.
 */
export function SendStatus({ msg }: { msg: Message }) {
  if (msg.failed && msg.clientId) {
    const clientId = msg.clientId
    return (
      <div className="send-status failed" role="alert" data-testid="send-failed">
        <span className="send-status-text">{msg.error ?? 'Not sent.'}</span>
        <button type="button" className="link-btn" onClick={() => void actions.retrySend(clientId)}>
          Retry
        </button>
        <button type="button" className="link-btn" onClick={() => actions.discardFailed(clientId)}>
          Discard
        </button>
      </div>
    )
  }
  if (msg.pending) {
    return (
      <div className="send-status pending" role="status" data-testid="send-pending">
        Sending...
      </div>
    )
  }
  return null
}
