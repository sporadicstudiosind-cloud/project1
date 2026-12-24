import { nameIn } from '../conv'
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { actions } from '../actions'
import { api } from '../api'
import { compressImageForUpload, isCompressible } from '../media/compressImage' // ---- media ----
import '../media.css' // ---- media ----
import { describeSendError, refusalReason, retryAfterSeconds } from '../composerErrors'
import { useAppState } from '../hooks'
import { store } from '../store'
import type { Attachment, Message } from '../types'
import { Icon, IconButton } from './Icon'
import { SuspendedBanner, useSuspendedUntil } from './moderation/suspension'
import { getDraft, saveDraft } from '../drafts'
import { useMentionAutocomplete } from './MentionPopup'
import { EmojiPicker } from './chat/EmojiPicker'
import { useEmojiShortcodes } from './chat/emojiShortcodes'
import { PollButton } from './PollDialog'
import { ScheduledChip } from './chat/Schedule'
import { HoldSendButton } from './chat/HoldSendButton'
import { ScheduleWheel } from './chat/ScheduleWheel'
import { VoiceRecorder } from './VoiceRecorder'
import { GifPicker } from './chat/GifPicker'
import { gifAttachment, useGifsEnabled, type Gif } from '../gifApi'
import './chat/composer.css'
import { useCommandAutocomplete } from './chat/CommandPopup' // ---- chatfx ----

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
/** Messages are limited to 4000 characters by default (custom-role perks raise it: me.limits); the counter appears 500 before the cap. */
const DEFAULT_MAX_BODY = 4000
const TYPING_IDLE_MS = 2500
const TYPING_REFRESH_MS = 2000
const FORMAT_KEYS: Record<string, string> = { b: '**', i: '*', e: '`' }

type SendInput = Parameters<typeof actions.sendMessage>[1]

interface ComposerProps {
  conversationId: number
  replyTo: Message | null
  onCancelReply: () => void
  onSent: () => void
}

/** A file picked, pasted or dropped, uploading or ready to go with the next message. */
interface Staged {
  key: string
  name: string
  size: number
  previewUrl: string | null
  status: 'optimizing' | 'uploading' | 'ready' | 'error'
  attachment: Attachment | null
  error: string | null
}

let keySeq = 0
const newKey = () => `staged-${Date.now()}-${keySeq++}`

export function Composer({ conversationId, replyTo, onCancelReply, onSent }: ComposerProps) {
  // Restored from the per-conversation draft; ChatView remounts this when the conversation changes.
  const [text, setText] = useState(() => getDraft(conversationId))
  const [staged, setStaged] = useState<Staged[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [slowUntil, setSlowUntil] = useState<number | null>(null)
  const [slowKind, setSlowKind] = useState<'slow' | 'flood'>('slow') // ---- algo ---- slow mode or the flood limit
  const [now, setNow] = useState(() => Date.now())
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [gifOpen, setGifOpen] = useState(false)
  const [wheelOpen, setWheelOpen] = useState(false)
  const [extrasOpen, setExtrasOpen] = useState(false)
  const extrasRef = useRef<HTMLDivElement>(null)
  // Close the phone tray on an outside tap.
  useEffect(() => {
    if (!extrasOpen) return
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (!extrasRef.current?.contains(t) && !(t as HTMLElement).closest?.('.composer-more')) setExtrasOpen(false)
    }
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setExtrasOpen(false)
      document.querySelector<HTMLElement>('[data-testid="composer-more"]')?.focus()
    }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('keydown', key)
    }
  }, [extrasOpen])
  const gifsOn = useGifsEnabled()
  const [dragging, setDragging] = useState(false)
  const [dropHost, setDropHost] = useState<HTMLElement | null>(null)
  // Edit mode: the composer holds the text of your last message; Enter saves it, Escape cancels.
  const [editing, setEditing] = useState<{ messageId: number } | null>(null)
  // The draft that was in the composer before editing started, restored on save or cancel.
  const draftStashRef = useRef('')
  const suspendedUntil = useSuspendedUntil()
  const appState = useAppState()
  const conv = appState.conversations[conversationId]
  const myId = appState.me?.id
  const MAX_BODY = appState.me?.limits?.messageMax ?? DEFAULT_MAX_BODY
  const COUNT_FROM = MAX_BODY - 500
  const maxUploadBytes = appState.me?.limits?.uploadMax ?? MAX_UPLOAD_BYTES
  const taRef = useRef<HTMLTextAreaElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const typingRef = useRef({ active: false, sentAt: 0 })
  const idleTimer = useRef<number | null>(null)
  // Where the caret should go after the next render (set by pickers and formatting; applied in a layout effect).
  const caretRef = useRef<[number, number] | null>(null)
  // Latest values for event handlers and native listeners that outlive a render.
  const textRef = useRef(text)
  textRef.current = text
  const stagedRef = useRef(staged)
  stagedRef.current = staged
  const suspendedRef = useRef(suspendedUntil !== null)
  suspendedRef.current = suspendedUntil !== null
  const stageRef = useRef<(files: File[]) => void>(() => {})

  const mention = useMentionAutocomplete(conversationId, taRef, setText, caretRef)
  const shortcodes = useEmojiShortcodes(taRef, setText, caretRef)
  const commands = useCommandAutocomplete(text, editing === null, taRef, setText, caretRef) // ---- chatfx ----

  // Every text change is the draft; sending clears the text, which clears the draft. While editing, the
  // text belongs to the message being edited, so the draft is left alone.
  useEffect(() => {
    if (editing === null) saveDraft(conversationId, text)
  }, [conversationId, text, editing])

  // Applies a caret target set by a picker, after React has committed the new value.
  useLayoutEffect(() => {
    const caret = caretRef.current
    const el = taRef.current
    if (!caret || !el) return
    caretRef.current = null
    el.setSelectionRange(caret[0], caret[1])
  })

  // Grow the textarea with its content, including when text changes without a keystroke (picks, quotes).
  useLayoutEffect(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [text])

  // Slow-mode countdown: re-render twice a second until the wait is over.
  useEffect(() => {
    if (slowUntil === null) return
    const tick = () => {
      const t = Date.now()
      setNow(t)
      if (t >= slowUntil) setSlowUntil(null)
    }
    tick()
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [slowUntil])
  const slowLeft = slowUntil !== null && slowUntil > now ? Math.ceil((slowUntil - now) / 1000) : 0

  const stopTyping = () => {
    if (idleTimer.current !== null) {
      window.clearTimeout(idleTimer.current)
      idleTimer.current = null
    }
    if (typingRef.current.active) {
      typingRef.current.active = false
      actions.setTyping(conversationId, false)
    }
  }

  // Clears the typing flag when the conversation changes or the composer unmounts.
  useEffect(() => stopTyping, [conversationId])

  // Revoke image previews when the composer unmounts.
  useEffect(
    () => () => {
      stagedRef.current.forEach((s) => s.previewUrl && URL.revokeObjectURL(s.previewUrl))
    },
    [],
  )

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

  /** Inserts at the caret (or appends when the textarea has no selection yet). */
  const insertAtCaret = (insert: string) => {
    const el = taRef.current
    const cur = textRef.current
    const start = el?.selectionStart ?? cur.length
    const end = el?.selectionEnd ?? start
    const pos = start + insert.length
    caretRef.current = [pos, pos]
    el?.focus()
    setText(cur.slice(0, start) + insert + cur.slice(end))
  }

  /** Wraps the selection in a markdown mark (or inserts an empty pair with the caret between). */
  const wrapSelection = (mark: string) => {
    const el = taRef.current
    const cur = textRef.current
    const start = el?.selectionStart ?? cur.length
    const end = el?.selectionEnd ?? start
    const next = cur.slice(0, start) + mark + cur.slice(start, end) + mark + cur.slice(end)
    caretRef.current = start === end ? [start + mark.length, start + mark.length] : [start + mark.length, end + mark.length]
    el?.focus()
    setText(next)
  }

  const removeStaged = (key: string) => {
    const gone = stagedRef.current.find((s) => s.key === key)
    if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl)
    setStaged((cur) => cur.filter((s) => s.key !== key))
  }

  const stageFiles = (files: File[]) => {
    if (suspendedRef.current) {
      setNotice("Your account is suspended, so you can't attach files right now.")
      return
    }
    for (const file of files) {
      if (file.size > maxUploadBytes) {
        setNotice(`${file.name || 'That file'} is larger than ${Math.round(maxUploadBytes / (1024 * 1024))} MB.`)
        continue
      }
      const key = newKey()
      const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : null
      setStaged((cur) => [
        ...cur,
        { key, name: file.name || 'Pasted file', size: file.size, previewUrl, status: isCompressible(file) ? 'optimizing' : 'uploading', attachment: null, error: null },
      ])
      // ---- media ---- strip metadata + downscale photos, then upload
      compressImageForUpload(file).then((out) => {
        if (out !== file) setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, name: out.name, size: out.size, status: 'uploading' } : s)))
        else setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, status: 'uploading' } : s)))
        return api.upload(out)
      }).then(
        (attachment) => setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, status: 'ready', attachment } : s))),
        (err) => setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, status: 'error', error: describeSendError(err) } : s))),
      )
    }
  }
  stageRef.current = stageFiles

  /**
   * A refused message (blocklist, slow mode, suspension, size) is not kept in the thread. Its text and files go
   * back into the composer, and the reason is shown above it.
   */
  const giveBack = (err: unknown, body: string, chip: Staged | null) => {
    const seconds = retryAfterSeconds(err)
    if (seconds !== null) {
      setSlowKind(refusalReason(err) === 'rate_limited' ? 'flood' : 'slow')
      setSlowUntil(Date.now() + seconds * 1000)
    } else setNotice(describeSendError(err))
    if (body) setText((cur) => (cur.trim() ? `${body}\n${cur}` : body))
    if (chip?.attachment) setStaged((cur) => [...cur, { ...chip, key: newKey(), status: 'ready', error: null }])
  }

  const anyUploading = staged.some((s) => s.status === 'uploading' || s.status === 'optimizing')
  const anyFailed = staged.some((s) => s.status === 'error')
  const body = text.trim()
  const overLimit = body.length > MAX_BODY
  const blocked = suspendedUntil !== null || slowLeft > 0 || anyUploading || anyFailed || overLimit
  const canSend = (body.length > 0 || staged.length > 0) && !blocked

  const cancelEdit = () => {
    setEditing(null)
    setText(draftStashRef.current)
    taRef.current?.focus()
  }

  const submitEdit = (messageId: number) => {
    if (body.length === 0 || overLimit || suspendedUntil !== null) return
    const value = body
    setEditing(null)
    setText(draftStashRef.current)
    taRef.current?.focus()
    actions.editMessage(conversationId, messageId, value).catch((err: unknown) => {
      setNotice(describeSendError(err))
      setText((cur) => (cur ? cur : value))
    })
  }

  // A picked GIF is sent at once as its own message (no text, no staging). KLIPY results are already content-filtered.
  const sendGif = (gif: Gif) => {
    setGifOpen(false)
    const input: SendInput = { body: '', attachment: gifAttachment(gif) }
    if (replyTo) input.replyToId = replyTo.id
    actions.sendMessage(conversationId, input).catch((err: unknown) => setNotice(describeSendError(err)))
  }

  const send = () => {
    if (editing) {
      submitEdit(editing.messageId)
      return
    }
    if (!canSend) return
    const sentStaged = staged
    // One message per file; the text rides with the first. Replies attach to the first message.
    const ready = sentStaged.filter((s) => s.attachment)
    const batch: { input: SendInput; chip: Staged | null }[] =
      ready.length === 0
        ? [{ input: { body }, chip: null }]
        : ready.map((s, i) => ({ input: { body: i === 0 ? body : '', attachment: s.attachment ?? undefined }, chip: s }))
    if (replyTo) batch[0].input.replyToId = replyTo.id
    // Clear at once so nothing typed while the messages are in flight is lost.
    setText('')
    setStaged([])
    setNotice(null)
    stopTyping()
    onSent()
    for (const { input, chip } of batch) {
      actions.sendMessage(conversationId, input).then(
        () => {
          if (chip?.previewUrl) URL.revokeObjectURL(chip.previewUrl)
        },
        (err: unknown) => giveBack(err, input.body ?? '', chip),
      )
    }
    taRef.current?.focus()
  }

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target
    setText(el.value)
    mention.onTextChange(el)
    shortcodes.onTextChange(el)
    if (el.value.trim()) noteTyping()
    else stopTyping()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl/Cmd+Shift+Enter: schedule instead of send (keyboard route to the hold gesture).
    if (e.key === 'Enter' && e.shiftKey && (e.ctrlKey || e.metaKey) && text.trim() && editing === null && staged.length === 0) {
      e.preventDefault()
      setWheelOpen(true)
      return
    }
    if (mention.onKeyDown(e) || shortcodes.onKeyDown(e) || commands.onKeyDown(e)) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && !e.altKey && !e.shiftKey && FORMAT_KEYS[e.key.toLowerCase()]) {
      e.preventDefault()
      wrapSelection(FORMAT_KEYS[e.key.toLowerCase()])
      return
    }
    if (e.key === 'Escape' && editing) {
      e.preventDefault()
      cancelEdit()
      return
    }
    // ArrowUp in an empty composer is handled by SHELL (it dispatches sillychat:edit-last); see the listener below.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files)
    if (files.length === 0) return
    // Text on the clipboard wins; a copied image comes without plain text.
    if (e.clipboardData.getData('text/plain')) return
    e.preventDefault()
    stageFiles(files)
  }

  // Quote from a message. The sender (MessageMenu) has already "> "-prefixed the text; it goes in at the caret.
  // Only the open conversation takes it.
  useEffect(() => {
    const onQuote = (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId: number; text: string }>).detail
      if (!detail || detail.conversationId !== conversationId || !detail.text) return
      const quoted = detail.text.endsWith('\n') ? detail.text : `${detail.text}\n`
      const cur = textRef.current
      const before = cur.slice(0, taRef.current?.selectionStart ?? cur.length)
      insertAtCaret((before && !before.endsWith('\n') ? '\n' : '') + quoted)
    }
    window.addEventListener('sillychat:quote', onQuote)
    return () => window.removeEventListener('sillychat:quote', onQuote)
    // insertAtCaret reads only refs and the stable setText, so it does not need to be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId])

  // "Edit my last message": SHELL fires this on ArrowUp in an empty composer, with the textarea as the target.
  // The composer takes the text of your newest message into edit mode.
  useEffect(() => {
    const onEditLast = (e: Event) => {
      const target = (e as CustomEvent<{ target?: unknown }>).detail?.target
      if (!target || target !== taRef.current) return
      if (textRef.current !== '' || stagedRef.current.length > 0 || suspendedRef.current) return
      const { messages, me } = store.getState()
      const mine = messages[conversationId]?.items.findLast((m) => m.id > 0 && m.userId === me?.id && !m.deleted && m.body)
      if (!mine) return
      draftStashRef.current = textRef.current
      setEditing({ messageId: mine.id })
      setText(mine.body)
      caretRef.current = [mine.body.length, mine.body.length]
      taRef.current?.focus()
    }
    window.addEventListener('sillychat:edit-last', onEditLast)
    return () => window.removeEventListener('sillychat:edit-last', onEditLast)
  }, [conversationId])

  // Drag and drop over the whole chat section. Listeners sit on the section so the drop target is the chat, not
  // only the input row. The overlay is portalled into that section.
  useEffect(() => {
    const host = taRef.current?.closest<HTMLElement>('.chat') ?? null
    setDropHost(host)
    if (!host) return
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth += 1
      if (!suspendedRef.current) setDragging(true)
    }
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = suspendedRef.current ? 'none' : 'copy'
    }
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length > 0) stageRef.current(files)
    }
    host.addEventListener('dragenter', onEnter)
    host.addEventListener('dragover', onOver)
    host.addEventListener('dragleave', onLeave)
    host.addEventListener('drop', onDrop)
    return () => {
      host.removeEventListener('dragenter', onEnter)
      host.removeEventListener('dragover', onOver)
      host.removeEventListener('dragleave', onLeave)
      host.removeEventListener('drop', onDrop)
    }
  }, [conversationId])

  const slowHint = conv?.slowModeSeconds ? ` · Slow mode: one message every ${conv.slowModeSeconds}s` : ''
  const counterClass = body.length > MAX_BODY ? 'over' : text.length > MAX_BODY - 100 ? 'near' : ''

  return (
    <div className="composer-wrap">
      {suspendedUntil !== null && <SuspendedBanner until={suspendedUntil} />}
      {editing && (
        <div className="reply-bar edit-bar" data-testid="edit-bar">
          <div className="reply-bar-text">
            <span className="rq-author">Editing your message</span>
            <span className="reply-bar-body">Enter to save · Esc to cancel</span>
          </div>
          <IconButton label="Cancel edit" onClick={cancelEdit}>
            <Icon name="close" size={16} />
          </IconButton>
        </div>
      )}
      {replyTo && !editing && (
        <div className="reply-bar">
          <div className="reply-bar-text">
            <span className="rq-author">
              {replyTo.userId === myId
                ? 'Replying to yourself'
                : `Replying to ${conv ? nameIn(conv, replyTo.userId, replyTo.author.displayName) : replyTo.author.displayName}`}
            </span>
            <span className="reply-bar-body">{replyTo.deleted ? 'Message deleted' : replyTo.body || 'Attachment'}</span>
          </div>
          <IconButton label="Cancel reply" onClick={onCancelReply}>
            <Icon name="close" size={16} />
          </IconButton>
        </div>
      )}
      {staged.length > 0 && (
        <ul className="attach-tray" aria-label="Files to send">
          {staged.map((s) => (
            <li key={s.key} className={`attach-chip${s.status === 'error' ? ' error' : ''}`} data-testid="attach-chip">
              {s.previewUrl ? (
                <img className="attach-thumb" src={s.previewUrl} alt="" />
              ) : (
                <Icon name="paperclip" size={14} />
              )}
              <span className="attach-chip-name" title={s.name}>{s.name}</span>
              <span className="attach-chip-status">
                {s.status === 'optimizing' ? <span data-testid="attach-optimizing" className="media-optimizing">Optimizing…</span> : s.status === 'uploading' ? 'Uploading...' : s.status === 'error' ? s.error : formatSize(s.size)}
              </span>
              <button type="button" className="attach-remove" aria-label={`Remove ${s.name}`} onClick={() => removeStaged(s.key)}>
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {slowLeft > 0 && (
        <div className="composer-notice slow" role="status" data-testid="slow-mode-notice">
          <span className="composer-notice-text">
            {slowKind === 'flood' ? `You're sending messages too fast. You can send again in ${slowLeft}s` : `Slow mode: you can send again in ${slowLeft}s`}
          </span>
        </div>
      )}
      {notice && (
        <div className="composer-notice error composer-error" role="alert" data-testid="composer-notice">
          <span className="composer-notice-text">{notice}</span>
          <button type="button" className="composer-notice-dismiss" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      {mention.popup}
      {shortcodes.popup}
      {commands.popup}
      {gifOpen && (
        <div className="gif-anchor">
          <GifPicker onPick={sendGif} onClose={() => setGifOpen(false)} />
        </div>
      )}
      {emojiOpen && (
        <EmojiPicker anchor={rowRef.current} onPick={(emoji) => insertAtCaret(emoji)} onClose={() => setEmojiOpen(false)} />
      )}
      <ScheduledChip conversationId={conversationId} />
      <div className="composer" ref={rowRef}>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            stageFiles(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {/* Phones: attach, poll and voice fold behind "+" so the text box gets the width. Desktop: always inline. */}
        <button
          type="button"
          className={`icon-btn composer-more${extrasOpen ? ' is-open' : ''}`}
          data-testid="composer-more"
          aria-label={extrasOpen ? 'Hide more options' : 'More options'}
          aria-expanded={extrasOpen}
          aria-haspopup="true"
          onClick={() => setExtrasOpen((o) => !o)}
        >
          <Icon name="plus" />
        </button>
        <div className={`composer-extras${extrasOpen ? ' open' : ''}`} ref={extrasRef} role="group" aria-label="Attach and record">
        <span className="composer-extra" onClickCapture={() => setExtrasOpen(false)}>
        <IconButton label="Attach file" onClick={() => fileRef.current?.click()} disabled={suspendedUntil !== null}>
          <Icon name="paperclip" />
        </IconButton>
        </span>
        <span className="composer-extra" onClickCapture={() => setExtrasOpen(false)}>
          <PollButton conversationId={conversationId} />
        </span>
        <VoiceRecorder conversationId={conversationId} disabled={suspendedUntil !== null} />
        </div>
        <IconButton
          label="Insert emoji"
          testid="emoji-button"
          aria-expanded={emojiOpen}
          disabled={suspendedUntil !== null}
          onClick={() => setEmojiOpen((open) => !open)}
        >
          <Icon name="smile" />
        </IconButton>
        {gifsOn && (
          <IconButton
            label="Insert GIF"
            testid="gif-button"
            aria-expanded={gifOpen}
            disabled={suspendedUntil !== null}
            onClick={() => setGifOpen((open) => !open)}
          >
            <span className="gif-button-label" aria-hidden="true">GIF</span>
          </IconButton>
        )}
        <textarea
          ref={taRef}
          data-testid="message-input"
          disabled={suspendedUntil !== null}
          rows={1}
          placeholder="Write a message"
          aria-label="Message"
          aria-autocomplete="list"
          aria-activedescendant={mention.activeDescendant ?? shortcodes.activeDescendant ?? commands.activeDescendant}
          value={text}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <HoldSendButton
          canSend={canSend}
          canSchedule={!!text.trim() && suspendedUntil === null && editing === null && staged.length === 0}
          title={slowLeft > 0 ? `${slowKind === 'flood' ? 'Too fast' : 'Slow mode'}: ${slowLeft}s` : 'Send'}
          onSend={send}
          onHold={() => setWheelOpen(true)}
        />
        {wheelOpen && (
          <ScheduleWheel
            conversationId={conversationId}
            body={text}
            onClose={() => setWheelOpen(false)}
            onScheduled={() => {
              setText('')
              setNotice(null)
              stopTyping()
            }}
          />
        )}
      </div>
      <div className="composer-hints">
        <div className="composer-format" role="group" aria-label="Formatting">
          <button
            type="button"
            className="fmt-btn"
            data-testid="format-bold"
            title="Bold (Ctrl+B)"
            aria-label="Bold"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => wrapSelection('**')}
          >
            <b>B</b>
          </button>
          <button
            type="button"
            className="fmt-btn"
            data-testid="format-italic"
            title="Italic (Ctrl+I)"
            aria-label="Italic"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => wrapSelection('*')}
          >
            <i>I</i>
          </button>
          <button
            type="button"
            className="fmt-btn"
            data-testid="format-code"
            title="Code (Ctrl+E)"
            aria-label="Code"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => wrapSelection('`')}
          >
            <code>{'</>'}</code>
          </button>
        </div>
        <span className="composer-hint-text">Enter sends · Shift+Enter for a new line{slowHint}</span>
        {text.length >= COUNT_FROM && (
          <span className={`composer-count ${counterClass}`} data-testid="composer-count">
            {text.length}/{MAX_BODY}
          </span>
        )}
      </div>
      {dragging && dropHost && createPortal(
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-card">Drop to upload</div>
        </div>,
        dropHost,
      )}
    </div>
  )
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
