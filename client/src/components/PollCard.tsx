import { useEffect, useState } from 'react'
import { closePoll, votePoll } from '../featureActions'
import { errorMessage } from '../api'
import type { Conversation, Me, Message, Poll } from '../types'
import { Tooltip } from '../ui'
import { Avatar } from './Avatar'
import './features.css'

interface PollCardProps {
  msg: Message
  poll: Poll
  conv: Conversation
  me: Me
}

/** Poll inside a message bubble: vote buttons, percentage bars, voters, and close control. */
export function PollCard({ msg, poll, conv, me }: PollCardProps) {
  const mine = poll.options.filter((o) => o.mine).map((o) => o.id)
  const mineKey = mine.join(',')
  const [selected, setSelected] = useState<number[]>(mine)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Server state wins whenever my votes change (including after a socket update).
  useEffect(() => {
    setSelected(mineKey ? mineKey.split(',').map(Number) : [])
  }, [mineKey])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const choose = (optionId: number) => {
    if (poll.closed || busy) return
    if (poll.multiple) {
      setSelected((cur) => (cur.includes(optionId) ? cur.filter((x) => x !== optionId) : [...cur, optionId]))
      return
    }
    void run(() => votePoll(msg.id, [optionId]))
  }

  const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b).join(',')
  const dirty = poll.multiple && sorted(selected) !== sorted(mine)
  const isAuthor = msg.userId === me.id
  const canClose = !poll.closed && (isAuthor || conv.myRole === 'owner' || conv.myRole === 'admin')

  return (
    <div className="poll-card" data-testid="poll-card">
      <div className="poll-question">{poll.question}</div>
      <div className="poll-meta">
        {poll.multiple ? 'Choose one or more' : 'Choose one'}
        {poll.anonymous ? ' · Anonymous' : ''}
      </div>

      <div className="poll-options">
        {poll.options.map((o) => {
          const pct = poll.totalVoters > 0 ? Math.round((o.votes / poll.totalVoters) * 100) : 0
          const picked = poll.multiple ? selected.includes(o.id) : o.mine
          const voters = poll.anonymous
            ? []
            : (o.voterIds ?? []).map((id) => conv.members.find((m) => m.id === id)).filter((m) => m !== undefined)
          return (
            <div key={o.id} className="poll-option-wrap">
              <button
                type="button"
                data-testid="poll-option"
                className={`poll-option${picked ? ' picked' : ''}`}
                aria-pressed={picked}
                disabled={poll.closed || busy}
                onClick={() => choose(o.id)}
              >
                <span className="poll-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
                <span className="poll-option-text">{o.text}</span>
                <span className="poll-pct">
                  {pct}% · {o.votes}
                </span>
              </button>
              {voters.length > 0 && (
                <Tooltip label={`Voted: ${voters.map((v) => v.displayName).join(', ')}`}>
                  <div className="poll-voters" role="img" aria-label={`Voted: ${voters.map((v) => v.displayName).join(', ')}`} tabIndex={0}>
                    {voters.map((v) => (
                      <Avatar key={v.id} name={v.displayName} color={v.avatarColor} url={v.avatarUrl} size={18} />
                    ))}
                  </div>
                </Tooltip>
              )}
            </div>
          )
        })}
      </div>

      <div className="poll-foot">
        <span className="poll-total">
          {poll.totalVoters} {poll.totalVoters === 1 ? 'vote' : 'votes'}
        </span>
        {poll.closed && <span className="poll-closed">Poll closed</span>}
        {poll.multiple && !poll.closed && (
          <button
            type="button"
            className="btn small primary"
            data-testid="poll-vote-submit"
            disabled={!dirty || busy}
            onClick={() => void run(() => votePoll(msg.id, selected))}
          >
            Submit vote
          </button>
        )}
        {canClose && (
          <button
            type="button"
            className="btn small"
            data-testid="poll-close"
            disabled={busy}
            onClick={() => void run(() => closePoll(msg.id))}
          >
            Close poll
          </button>
        )}
      </div>
      {error && <div className="msg-error">{error}</div>}
    </div>
  )
}
