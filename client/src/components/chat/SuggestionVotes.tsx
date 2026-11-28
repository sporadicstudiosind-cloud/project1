import { useState } from 'react'
import { ApiError, errorMessage } from '../../api'
import { toast } from '../../ui'
import { castVote, isVotable, useVotes } from '../../suggestionVotes'
import type { Conversation, Me, Message } from '../../types'
import './suggestions.css'

// ---- algo ---- Suggestion box: 👍/👎 votes on each top-level suggestion (the Top / New sort is in TopSuggestions.tsx).

/** Vote buttons under a suggestion. Your own suggestion shows the counts but cannot be voted on. */
export function SuggestionVotes({ msg, conv, me }: { msg: Message; conv: Conversation; me: Me }) {
  const votes = useVotes(msg)
  const [busy, setBusy] = useState(false)
  if (!isVotable(msg, conv.globalKind)) return null
  const own = msg.userId === me.id
  const vote = async (value: 1 | -1) => {
    if (busy || own) return
    setBusy(true)
    try {
      await castVote(msg, value)
    } catch (err) {
      const retry = err instanceof ApiError && err.status === 429 ? Number((err.data as { retryAfter?: number } | null)?.retryAfter) : NaN
      toast.error(Number.isFinite(retry) ? `${errorMessage(err)}. Try again in ${Math.max(1, Math.ceil(retry))}s.` : errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  const btn = (value: 1 | -1, glyph: string, count: number, word: string) => {
    const pressed = votes.mine === value
    return (
      <button
        type="button"
        className={`sv-btn${pressed ? ' on' : ''}${value === 1 ? ' up' : ' down'}`}
        aria-pressed={own ? undefined : pressed}
        disabled={own || busy}
        aria-label={own ? `${count} ${word}${count === 1 ? '' : 's'}` : `${pressed ? 'Remove ' : ''}${word} (${count})`}
        title={own ? "You can't vote on your own suggestion" : pressed ? `Remove your ${word}` : word}
        data-testid={value === 1 ? 'vote-up' : 'vote-down'}
        onClick={() => void vote(value)}
      >
        <span aria-hidden="true">{glyph}</span>
        <span className="sv-count" data-testid={value === 1 ? 'vote-up-count' : 'vote-down-count'}>{count}</span>
      </button>
    )
  }
  return (
    <div className="suggestion-votes" role="group" aria-label="Votes" data-testid="suggestion-votes">
      {btn(1, '👍', votes.up, 'upvote')}
      {btn(-1, '👎', votes.down, 'downvote')}
    </div>
  )
}
