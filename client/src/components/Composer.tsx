import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import type { Attachment, Message } from '../types'
import { Icon, IconButton } from './Icon'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const TYPING_IDLE_MS = 2500
const TYPING_REFRESH_MS = 2000

interface ComposerProps {
  conversationId: number
  replyTo: Message | null
  onCancelReply: () => void
  onSent: () => void
}

export function Composer({ conversationId, replyTo, onCancelReply, onSent }: ComposerProps) {
  const [text, setText] = useState('')
  const [attachment, setAttachment] = useState<Attachment | null>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const typingRef = useRef({ active: false, sentAt: 0 })
  const idleTimer = useRef<number | null>(null)

  const stopTyping = useCallback(() => {
    if (idleTimer.current !== null) {
      window.clearTimeout(idleTimer.current)
      idleTimer.current = null
    }
    if (typingRef.current.active) {
      typingRef.current.active = false
      actions.setTyping(conversationId, false)
    }
  }, [conversationId])

  // Clears the typing flag when the conversation changes or the composer unmounts.
  useEffect(() => stopTyping, [stopTyping])

  const noteTyping = () => {
    const t = typingRef.current
    const now = Date.now()
    if (!t.active || now - t.sentAt > TYPING_REFRESH_MS) {
      t.active = true
      t.sentAt = now
      actions.setTyping(conversationId, true)
    }
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(stopTyping, TYPING_IDLE_MS)
  }

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target
    setText(el.value)
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
    if (el.value.trim()) noteTyping()
    else stopTyping()
  }

  const send = async () => {
    const body = text.trim()
    if ((!body && !attachment) || uploading) return
    const sentAttachment = attachment
    const sentReply = replyTo
    // Clear immediately so text typed while the request is in flight is never wiped afterwards.
    setText('')
    setAttachment(null)
    if (taRef.current) taRef.current.style.height = 'auto'
    setError(null)
    stopTyping()
    try {
      await actions.sendMessage(conversationId, {
        body,
        replyToId: sentReply?.id,
        attachment: sentAttachment ?? undefined,
      })
      onSent()
    } catch (err) {
      setError(errorMessage(err))
      setText((cur) => (cur ? cur : body))
      setAttachment((cur) => cur ?? sentAttachment)
    }
    taRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  const onFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('Files must be 10 MB or smaller')
      return
    }
    setUploading(true)
    setError(null)
    try {
      setAttachment(await api.upload(file))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const canSend = (text.trim().length > 0 || attachment !== null) && !uploading

  return (
    <div className="composer-wrap">
      {replyTo && (
        <div className="reply-bar">
          <div className="reply-bar-text">
            <span className="rq-author">Replying to {replyTo.author.displayName}</span>
            <span className="reply-bar-body">{replyTo.deleted ? 'Message deleted' : replyTo.body || 'Attachment'}</span>
          </div>
          <IconButton label="Cancel reply" onClick={onCancelReply}>
            <Icon name="close" size={16} />
          </IconButton>
        </div>
      )}
      {attachment && (
        <div className="attach-pending">
          <Icon name="paperclip" size={14} />
          <span className="attach-pending-name">{attachment.name}</span>
          <button type="button" className="link-btn" onClick={() => setAttachment(null)}>
            Remove
          </button>
        </div>
      )}
      {error && <div className="form-error composer-error">{error}</div>}
      <div className="composer">
        <input
          ref={fileRef}
          type="file"
          hidden
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        <IconButton label="Attach file" onClick={() => fileRef.current?.click()} disabled={uploading}>
          <Icon name="paperclip" />
        </IconButton>
        <textarea
          ref={taRef}
          data-testid="message-input"
          rows={1}
          placeholder="Write a message"
          aria-label="Message"
          value={text}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="send-btn"
          data-testid="message-send"
          aria-label="Send message"
          title="Send"
          disabled={!canSend}
          onClick={() => void send()}
        >
          <Icon name="send" />
        </button>
      </div>
    </div>
  )
}
