import { useState, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { errorMessage } from '../api'
import { formatTime } from '../format'
import { renderMarkdown } from '../markdown'
import type { Attachment, Conversation, Me, Message } from '../types'
import { Avatar } from './Avatar'
import { Icon, IconButton } from './Icon'

const REACTION_EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🎉']

interface MessageItemProps {
  msg: Message
  first: boolean
  me: Me
  conv: Conversation
  onReply: (msg: Message) => void
}

export function MessageItem({ msg, first, me, conv, onReply }: MessageItemProps) {
  const mine = msg.userId === me.id
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState(msg.body)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (fn: () => Promise<void>) => {
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const saveEdit = async () => {
    const body = editText.trim()
    if (!body) return
    if (body === msg.body) {
      setEditing(false)
      return
    }
    await run(async () => {
      await actions.editMessage(conv.id, msg.id, body)
      setEditing(false)
    })
  }

  const onEditKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void saveEdit()
    } else if (e.key === 'Escape') {
      setEditing(false)
    }
  }

  const toggleReaction = (emoji: string) => {
    setPickerOpen(false)
    void run(() => actions.toggleReaction(conv.id, msg.id, emoji))
  }

  const canChange = mine && !msg.deleted

  return (
    <div
      className={`message${mine ? ' mine' : ''}${first ? ' first' : ' cont'}${msg.deleted ? ' deleted' : ''}`}
      data-testid="message-item"
      data-message-id={msg.id}
    >
      <div className="msg-avatar">
        {first && !mine && (
          <Avatar name={msg.author.displayName} color={msg.author.avatarColor} url={msg.author.avatarUrl} size={32} />
        )}
      </div>

      <div className="msg-content">
        {first && (
          <div className="msg-head">
            <span className="msg-author">{msg.author.displayName}</span>
            <span className="msg-time">{formatTime(msg.createdAt)}</span>
          </div>
        )}

        {msg.replyTo && (
          <div className="reply-quote">
            <span className="rq-author">{msg.replyTo.author.displayName}</span>
            <span className="rq-text">{msg.replyTo.body || 'Message deleted'}</span>
          </div>
        )}

        {editing ? (
          <div className="edit-box">
            <textarea
              className="input edit-input"
              data-testid="edit-input"
              value={editText}
              autoFocus
              rows={2}
              onChange={(e) => setEditText(e.target.value)}
              onKeyDown={onEditKey}
            />
            <div className="edit-hint">Enter to save, Esc to cancel</div>
          </div>
        ) : (
          <div className="bubble">
            {msg.deleted ? (
              <div className="msg-body" data-testid="message-body">
                <em>Message deleted</em>
              </div>
            ) : (
              msg.body && (
                <div className="msg-body" data-testid="message-body">
                  {renderMarkdown(msg.body)}
                </div>
              )
            )}
            {msg.attachment && !msg.deleted && <AttachmentView attachment={msg.attachment} />}
            {msg.editedAt && !msg.deleted && <span className="edited">edited</span>}
          </div>
        )}

        {!msg.deleted && msg.reactions.length > 0 && (
          <div className="reactions">
            {msg.reactions.map((r) => {
              const reacted = r.userIds.includes(me.id)
              return (
                <button
                  key={r.emoji}
                  type="button"
                  data-testid="reaction-chip"
                  className={`reaction-chip${reacted ? ' mine' : ''}`}
                  title={reacted ? 'Remove your reaction' : 'React'}
                  onClick={() => toggleReaction(r.emoji)}
                >
                  <span>{r.emoji}</span>
                  <span className="reaction-count">{r.count}</span>
                </button>
              )
            })}
          </div>
        )}

        {error && <div className="msg-error">{error}</div>}
      </div>

      {!msg.deleted && !editing && (
        <div className="msg-actions">
          <IconButton label="React" testid="message-react" onClick={() => setPickerOpen((o) => !o)}>
            <Icon name="smile" size={16} />
          </IconButton>
          <IconButton
            label="Reply"
            testid="message-reply"
            onClick={() => {
              setPickerOpen(false)
              onReply(msg)
            }}
          >
            <Icon name="reply" size={16} />
          </IconButton>
          {canChange && (
            <IconButton
              label="Edit"
              testid="message-edit"
              onClick={() => {
                setEditText(msg.body)
                setEditing(true)
              }}
            >
              <Icon name="edit" size={16} />
            </IconButton>
          )}
          {canChange && (
            <IconButton
              label="Delete"
              testid="message-delete"
              onClick={() => void run(() => actions.deleteMessage(conv.id, msg.id))}
            >
              <Icon name="trash" size={16} />
            </IconButton>
          )}
        </div>
      )}

      {pickerOpen && (
        <div className="reaction-picker" role="group" aria-label="Pick a reaction">
          {REACTION_EMOJI.map((emoji) => (
            <button
              key={emoji}
              type="button"
              data-testid="reaction-option"
              aria-label={`React with ${emoji}`}
              onClick={() => toggleReaction(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function AttachmentView({ attachment }: { attachment: Attachment }) {
  if (attachment.type.startsWith('image/')) {
    return (
      <a className="attach-image" href={attachment.url} target="_blank" rel="noopener noreferrer">
        <img src={attachment.url} alt={attachment.name} loading="lazy" />
      </a>
    )
  }
  return (
    <a className="attach-file" href={attachment.url} target="_blank" rel="noopener noreferrer" download={attachment.name}>
      <Icon name="paperclip" size={14} />
      <span>{attachment.name}</span>
    </a>
  )
}
