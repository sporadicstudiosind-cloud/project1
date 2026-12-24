import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button, Dialog, Icon, IconButton, Input, Popover, Switch, cx } from '../../ds'
import { nameIn } from '../../conv'
import { actions } from '../../actions'
import { api, req } from '../../api'
import { createPoll } from '../../featureActions'
import { compressImageForUpload, isCompressible } from '../../media/compressImage'
import { describeSendError, refusalReason, retryAfterSeconds } from '../../composerErrors'
import { useAppState } from '../../hooks'
import { store } from '../../store'
import { getDraft, saveDraft } from '../../drafts'
import type { Attachment, Message } from '../../types'
import { SuspendedBanner, useSuspendedUntil } from '../../components/moderation/suspension'
import { useMentionAutocomplete } from '../../components/MentionPopup'
import { EmojiPicker, useEmojiShortcodes } from '../../components/chat/EmojiPicker'
import { FxPicker } from './SendFx'
import { ScheduledChip } from '../../components/chat/Schedule'
import { HoldSendButton, ScheduleWheel } from '../../components/chat/ScheduleWheel'
import { VoiceRecorder } from '../../components/VoiceRecorder'
import { toast } from '../../ui'
import { CalendarGlyph, PollGlyph } from '../shell/icons'
import { GifPicker } from '../../components/chat/GifPicker'
import { useCommandAutocomplete } from '../../components/chat/CommandPopup'
import { gifAttachment, useGifsEnabled, type Gif } from '../../gifApi'
import { errorMessage, formatSize } from './parts'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_BODY = 4000
const TYPING_IDLE_MS = 2500
const TYPING_REFRESH_MS = 2000
const FORMAT_KEYS: Record<string, string> = { b: '**', i: '*', e: '`' }
const MIN_OPTIONS = 2
const MAX_OPTIONS = 10

type SendInput = Parameters<typeof actions.sendMessage>[1]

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

function PollDialog({ conversationId, onClose }: { conversationId: number; onClose: () => void }) {
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState<string[]>(['', ''])
  const [multiple, setMultiple] = useState(false)
  const [anonymous, setAnonymous] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const q = question.trim()
  const cleaned = options.map((o) => o.trim()).filter(Boolean)
  const valid = q.length > 0 && cleaned.length >= MIN_OPTIONS
  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError(null)
    try {
      await createPoll(conversationId, { question: q, options: cleaned, multiple, anonymous })
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} title="Create poll"
      actions={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button data-testid="poll-submit" disabled={!valid || busy} loading={busy} onClick={() => void submit()}>Create poll</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }} style={{ display: 'grid', gap: 'var(--ds-space-3)' }}>
        <Input label="Question" data-testid="poll-question" autoFocus maxLength={200} placeholder="Ask a question" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <div style={{ display: 'grid', gap: 'var(--ds-space-2)' }}>
          <span className="ds-label">Options</span>
          {options.map((opt, i) => (
            <div key={i} style={{ display: 'flex', gap: 'var(--ds-space-2)', alignItems: 'center' }}>
              <div style={{ flex: 1 }}>
                <Input data-testid="poll-option-input" maxLength={100} placeholder={`Option ${i + 1}`} aria-label={`Option ${i + 1}`} value={opt}
                  onChange={(e) => setOptions((cur) => cur.map((o, idx) => (idx === i ? e.target.value : o)))} />
              </div>
              {options.length > MIN_OPTIONS && <IconButton label="Remove option" size="sm" onClick={() => setOptions((cur) => cur.filter((_, idx) => idx !== i))}><Icon name="close" size={14} /></IconButton>}
            </div>
          ))}
          <div><Button size="sm" variant="secondary" data-testid="poll-add-option" disabled={options.length >= MAX_OPTIONS} onClick={() => setOptions((cur) => [...cur, ''])}>Add option</Button></div>
        </div>
        <Switch checked={multiple} onChange={setMultiple} label="Allow multiple choices" />
        <Switch checked={anonymous} onChange={setAnonymous} label="Anonymous voting" />
        {error && <div className="ds-hint ds-hint--error" role="alert">{error}</div>}
      </form>
    </Dialog>
  )
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const dayIso = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const REMIND = [{ min: 0, label: 'No reminder' }, { min: 15, label: '15 minutes before' }, { min: 60, label: '1 hour before' }, { min: 1440, label: '1 day before' }]

/** A plan is a poll (who is going) plus, if wanted, a scheduled message that reminds the chat. */
function PlanDialog({ conversationId, onClose }: { conversationId: number; onClose: () => void }) {
  const [what, setWhat] = useState('')
  const [where, setWhere] = useState('')
  const [day, setDay] = useState(() => dayIso(new Date(Date.now() + 86_400_000)))
  const [time, setTime] = useState('16:00')
  const [remind, setRemind] = useState(60)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const at = new Date(`${day}T${time}`)
  const valid = !!what.trim() && at.getTime() > Date.now()
  const submit = async () => {
    if (busy) return
    if (!valid) { setError(what.trim() ? 'Pick a time in the future.' : 'Say what the plan is.'); return }
    setBusy(true); setError(null)
    const when = at.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    const title = `📅 ${what.trim()}${where.trim() ? ` at ${where.trim()}` : ''}`
    try { await createPoll(conversationId, { question: `${title}\n${when}`, options: ['Going', 'Maybe', "Can't"], multiple: false, anonymous: false }) }
    catch (e) { setError(errorMessage(e)); setBusy(false); return }
    onClose()
    const sendAt = at.getTime() - remind * 60_000
    if (remind && sendAt > Date.now() + 60_000) {
      try { await req('POST', `/conversations/${conversationId}/scheduled`, { body: `⏰ Reminder: ${title}, ${when}`, sendAt }); toast.success('Plan posted. The reminder is set.') }
      catch (e) { toast.error(`The plan is posted, but the reminder was not set. ${errorMessage(e)}`) }
    }
  }
  return (
    <Dialog open onClose={onClose} title="Make a plan"
      actions={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button data-testid="plan-submit" disabled={busy} loading={busy} onClick={() => void submit()}>Post plan</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }} style={{ display: 'grid', gap: 'var(--ds-space-3)' }}>
        <Input label="What" data-testid="plan-what" autoFocus maxLength={80} placeholder="Basketball" value={what} onChange={(e) => setWhat(e.target.value)} />
        <Input label="Where (optional)" data-testid="plan-where" maxLength={60} placeholder="The park" value={where} onChange={(e) => setWhere(e.target.value)} />
        <div className="nx-plan-when">
          <Input label="Day" type="date" data-testid="plan-day" min={dayIso(new Date())} value={day} onChange={(e) => setDay(e.target.value)} />
          <Input label="Time" type="time" data-testid="plan-time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
        <label className="nx-plan-remind"><span className="ds-label">Remind this chat</span>
          <select className="input" data-testid="plan-remind" value={remind} onChange={(e) => setRemind(Number(e.target.value))}>{REMIND.map((r) => <option key={r.min} value={r.min}>{r.label}</option>)}</select>
        </label>
        {error && <div className="ds-hint ds-hint--error" role="alert">{error}</div>}
      </form>
    </Dialog>
  )
}

interface ComposerProps {
  conversationId: number
  replyTo: Message | null
  onCancelReply: () => void
  onSent: () => void
}

/** A little personality: a different prompt each time a chat opens. */
const SILLY_PLACEHOLDERS = ['Write a message', 'Say something silly…', 'Type away ✨', 'Spill the tea ☕', 'Drop a message 💬', 'What’s on your mind?', 'Yap here 🗣️']

export function Composer({ conversationId, replyTo, onCancelReply, onSent }: ComposerProps) {
  const [text, setText] = useState(() => getDraft(conversationId))
  const [staged, setStaged] = useState<Staged[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [slowUntil, setSlowUntil] = useState<number | null>(null)
  const [slowKind, setSlowKind] = useState<'slow' | 'flood'>('slow')
  const [now, setNow] = useState(() => Date.now())
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [gifOpen, setGifOpen] = useState(false)
  const [wheelOpen, setWheelOpen] = useState(false)
  const closeWheel = useCallback(() => setWheelOpen(false), [])
  const [pollOpen, setPollOpen] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [extrasOpen, setExtrasOpen] = useState(false)
  const plusRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!extrasOpen) return
    const away = (e: PointerEvent) => { if (!plusRef.current?.contains(e.target as Node)) setExtrasOpen(false) }
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setExtrasOpen(false); taRef.current?.focus() } }
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key, true) }
  }, [extrasOpen])
  const [selected, setSelected] = useState(false) // text is highlighted: offer bold / italic / code
  const [dragging, setDragging] = useState(false)
  const [dropHost, setDropHost] = useState<HTMLElement | null>(null)
  const [editing, setEditing] = useState<{ messageId: number } | null>(null)
  const draftStashRef = useRef('')
  const gifsOn = useGifsEnabled()
  const suspendedUntil = useSuspendedUntil()
  const appState = useAppState()
  const conv = appState.conversations[conversationId]
  const myId = appState.me?.id
  const MAX_BODY = appState.me?.limits?.messageMax ?? DEFAULT_MAX_BODY
  const COUNT_FROM = MAX_BODY - 500
  const maxUploadBytes = appState.me?.limits?.uploadMax ?? MAX_UPLOAD_BYTES
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [placeholder] = useState(() => SILLY_PLACEHOLDERS[Math.floor(Math.random() * SILLY_PLACEHOLDERS.length)])
  const fileRef = useRef<HTMLInputElement>(null)
  const typingRef = useRef({ active: false, sentAt: 0 })
  const idleTimer = useRef<number | null>(null)
  const caretRef = useRef<[number, number] | null>(null)
  const textRef = useRef(text)
  textRef.current = text
  const stagedRef = useRef(staged)
  stagedRef.current = staged
  const suspendedRef = useRef(suspendedUntil !== null)
  suspendedRef.current = suspendedUntil !== null
  const stageRef = useRef<(files: File[]) => void>(() => {})

  const mention = useMentionAutocomplete(conversationId, taRef, setText, caretRef)
  const shortcodes = useEmojiShortcodes(taRef, setText, caretRef)
  const commands = useCommandAutocomplete(text, editing === null, taRef, setText, caretRef)

  // Drafts per chat: every change is the draft; sending clears it. Editing leaves the draft alone.
  useEffect(() => { if (editing === null) saveDraft(conversationId, text) }, [conversationId, text, editing])

  useLayoutEffect(() => {
    const caret = caretRef.current
    const el = taRef.current
    if (!caret || !el) return
    caretRef.current = null
    el.setSelectionRange(caret[0], caret[1])
  })
  useLayoutEffect(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [text])

  useEffect(() => {
    if (slowUntil === null) return
    const tick = () => { const t = Date.now(); setNow(t); if (t >= slowUntil) setSlowUntil(null) }
    tick()
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [slowUntil])
  const slowLeft = slowUntil !== null && slowUntil > now ? Math.ceil((slowUntil - now) / 1000) : 0

  const stopTyping = () => {
    if (idleTimer.current !== null) { window.clearTimeout(idleTimer.current); idleTimer.current = null }
    if (typingRef.current.active) { typingRef.current.active = false; actions.setTyping(conversationId, false) }
  }
  useEffect(() => stopTyping, [conversationId])
  useEffect(() => () => { stagedRef.current.forEach((s) => s.previewUrl && URL.revokeObjectURL(s.previewUrl)) }, [])

  const noteTyping = () => {
    const t = typingRef.current
    const n = Date.now()
    if (!t.active || n - t.sentAt > TYPING_REFRESH_MS) { t.active = true; t.sentAt = n; actions.setTyping(conversationId, true) }
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(stopTyping, TYPING_IDLE_MS)
  }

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
  const wrapSelection = (mark: string) => {
    const el = taRef.current
    const cur = textRef.current
    const start = el?.selectionStart ?? cur.length
    const end = el?.selectionEnd ?? start
    caretRef.current = start === end ? [start + mark.length, start + mark.length] : [start + mark.length, end + mark.length]
    el?.focus()
    setText(cur.slice(0, start) + mark + cur.slice(start, end) + mark + cur.slice(end))
  }

  const removeStaged = (key: string) => {
    const gone = stagedRef.current.find((s) => s.key === key)
    if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl)
    setStaged((cur) => cur.filter((s) => s.key !== key))
  }

  const stageFiles = (files: File[]) => {
    if (suspendedRef.current) { setNotice("Your account is suspended, so you can't attach files right now."); return }
    for (const file of files) {
      if (file.size > maxUploadBytes) { setNotice(`${file.name || 'That file'} is larger than ${Math.round(maxUploadBytes / (1024 * 1024))} MB.`); continue }
      const key = newKey()
      const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : null
      setStaged((cur) => [...cur, { key, name: file.name || 'Pasted file', size: file.size, previewUrl, status: isCompressible(file) ? 'optimizing' : 'uploading', attachment: null, error: null }])
      compressImageForUpload(file).then((out) => {
        setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, ...(out !== file ? { name: out.name, size: out.size } : {}), status: 'uploading' } : s)))
        return api.upload(out)
      }).then(
        (attachment) => setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, status: 'ready', attachment } : s))),
        (err) => setStaged((cur) => cur.map((s) => (s.key === key ? { ...s, status: 'error', error: describeSendError(err) } : s))),
      )
    }
  }
  stageRef.current = stageFiles

  // A refused message goes back into the composer with the reason above it (slow mode, blocklist, size, suspension).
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

  const cancelEdit = () => { setEditing(null); setText(draftStashRef.current); taRef.current?.focus() }
  const submitEdit = (messageId: number) => {
    if (body.length === 0 || overLimit || suspendedUntil !== null) return
    const value = body
    setEditing(null)
    setText(draftStashRef.current)
    taRef.current?.focus()
    actions.editMessage(conversationId, messageId, value).catch((err: unknown) => { setNotice(describeSendError(err)); setText((cur) => (cur ? cur : value)) })
  }

  const sendGif = (gif: Gif) => {
    setGifOpen(false)
    const input: SendInput = { body: '', attachment: gifAttachment(gif) }
    if (replyTo) input.replyToId = replyTo.id
    actions.sendMessage(conversationId, input).catch((err: unknown) => setNotice(describeSendError(err)))
  }

  const send = (fx?: string) => {
    if (editing) { submitEdit(editing.messageId); return }
    if (!canSend) return
    const ready = staged.filter((s) => s.attachment)
    const batch: { input: SendInput; chip: Staged | null }[] =
      ready.length === 0 ? [{ input: { body }, chip: null }] : ready.map((s, i) => ({ input: { body: i === 0 ? body : '', attachment: s.attachment ?? undefined }, chip: s }))
    if (replyTo) batch[0].input.replyToId = replyTo.id
    if (fx) batch[0].input.fx = fx
    setText('')
    setStaged([])
    setNotice(null)
    stopTyping()
    onSent()
    for (const { input, chip } of batch) {
      actions.sendMessage(conversationId, input).then(
        () => { if (chip?.previewUrl) URL.revokeObjectURL(chip.previewUrl) },
        (err: unknown) => giveBack(err, input.body ?? '', chip),
      )
    }
    taRef.current?.focus()
  }

  const startEditLast = () => {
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

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target
    setText(el.value)
    mention.onTextChange(el)
    shortcodes.onTextChange(el)
    if (el.value.trim()) noteTyping()
    else stopTyping()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && e.shiftKey && (e.ctrlKey || e.metaKey) && text.trim() && editing === null && staged.length === 0) { e.preventDefault(); setWheelOpen(true); return }
    if (mention.onKeyDown(e) || shortcodes.onKeyDown(e) || commands.onKeyDown(e)) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && !e.altKey && !e.shiftKey && FORMAT_KEYS[e.key.toLowerCase()]) { e.preventDefault(); wrapSelection(FORMAT_KEYS[e.key.toLowerCase()]); return }
    if (e.key === 'Escape' && editing) { e.preventDefault(); cancelEdit(); return }
    if (e.key === 'ArrowUp' && text === '' && !editing) { e.preventDefault(); startEditLast(); return }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files)
    if (files.length === 0 || e.clipboardData.getData('text/plain')) return
    e.preventDefault()
    stageFiles(files)
  }

  // Quote from a message (event shared with 1.4) and "edit last" (event kept for parity).
  useEffect(() => {
    const onQuote = (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId: number; text: string }>).detail
      if (!detail || detail.conversationId !== conversationId || !detail.text) return
      const quoted = detail.text.endsWith('\n') ? detail.text : `${detail.text}\n`
      const cur = textRef.current
      const before = cur.slice(0, taRef.current?.selectionStart ?? cur.length)
      insertAtCaret((before && !before.endsWith('\n') ? '\n' : '') + quoted)
    }
    const onEditLast = (e: Event) => {
      const target = (e as CustomEvent<{ target?: unknown }>).detail?.target
      if (target && target === taRef.current) startEditLast()
    }
    window.addEventListener('sillychat:quote', onQuote)
    window.addEventListener('sillychat:edit-last', onEditLast)
    return () => { window.removeEventListener('sillychat:quote', onQuote); window.removeEventListener('sillychat:edit-last', onEditLast) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId])

  // Focus the composer when a reply starts.
  useEffect(() => { if (replyTo) taRef.current?.focus() }, [replyTo?.id])
  // Owner request: the caret lands in the composer every time a chat opens (switching chats reuses this component,
  // so this keys on conversationId). Skipped only while a dialog is open. preventScroll keeps the list where it is.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const a = document.activeElement as HTMLElement | null
      if (a?.closest('[aria-modal="true"]') || a === taRef.current) return
      taRef.current?.focus({ preventScroll: true })
    }, 60)
    return () => window.clearTimeout(t)
  }, [conversationId])

  // Drag and drop over the whole chat.
  useEffect(() => {
    const host = taRef.current?.closest<HTMLElement>('.nx-chat') ?? null
    setDropHost(host)
    if (!host) return
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const onEnter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth += 1; if (!suspendedRef.current) setDragging(true) }
    const onOver = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = suspendedRef.current ? 'none' : 'copy' }
    const onLeave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (depth === 0) setDragging(false) }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault(); depth = 0; setDragging(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length > 0) stageRef.current(files)
    }
    host.addEventListener('dragenter', onEnter); host.addEventListener('dragover', onOver); host.addEventListener('dragleave', onLeave); host.addEventListener('drop', onDrop)
    return () => { host.removeEventListener('dragenter', onEnter); host.removeEventListener('dragover', onOver); host.removeEventListener('dragleave', onLeave); host.removeEventListener('drop', onDrop) }
  }, [conversationId])

  const slowHint = conv?.slowModeSeconds ? ` · Slow mode: one message every ${conv.slowModeSeconds}s` : ''
  const counterClass = body.length > MAX_BODY ? 'nx-count--over' : text.length > MAX_BODY - 100 ? 'nx-count--near' : ''
  const off = suspendedUntil !== null

  return (
    <div className="nx-composer-wrap">
      {suspendedUntil !== null && <SuspendedBanner until={suspendedUntil} />}
      {editing && (
        <div className="nx-bar ds-glass" data-testid="edit-bar">
          <div className="nx-bar-text"><strong>Editing your message</strong><span>Enter to save · Esc to cancel</span></div>
          <IconButton label="Cancel edit" size="sm" onClick={cancelEdit}><Icon name="close" size={16} /></IconButton>
        </div>
      )}
      {replyTo && !editing && (
        <div className="nx-bar ds-glass" data-testid="reply-bar">
          <div className="nx-bar-text">
            <strong>{replyTo.userId === myId ? 'Replying to yourself' : `Replying to ${conv ? nameIn(conv, replyTo.userId, replyTo.author.displayName) : replyTo.author.displayName}`}</strong>
            <span>{replyTo.deleted ? 'Message deleted' : replyTo.body || 'Attachment'}</span>
          </div>
          <IconButton label="Cancel reply" size="sm" onClick={onCancelReply}><Icon name="close" size={16} /></IconButton>
        </div>
      )}
      {staged.length > 0 && (
        <ul className="nx-tray" aria-label="Files to send">
          {staged.map((s) => (
            <li key={s.key} className={cx('nx-tray-chip', s.status === 'error' && 'nx-tray-chip--error')} data-testid="attach-chip">
              {s.previewUrl ? <img src={s.previewUrl} alt="" /> : <Icon name="paperclip" size={14} />}
              <span className="nx-tray-name" title={s.name}>{s.name}</span>
              <span className="nx-tray-status">
                {s.status === 'optimizing' ? <span data-testid="attach-optimizing">Optimizing…</span> : s.status === 'uploading' ? 'Uploading...' : s.status === 'error' ? s.error : formatSize(s.size)}
              </span>
              <IconButton label={`Remove ${s.name}`} size="sm" onClick={() => removeStaged(s.key)}><Icon name="close" size={14} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      {slowLeft > 0 && (
        <div className="nx-notice" role="status" data-testid="slow-mode-notice">
          <span className="nx-notice-text">{slowKind === 'flood' ? `You're sending messages too fast. You can send again in ${slowLeft}s` : `Slow mode: you can send again in ${slowLeft}s`}</span>
        </div>
      )}
      {notice && (
        <div className="nx-notice nx-notice--error" role="alert" data-testid="composer-notice">
          <span className="nx-notice-text">{notice}</span>
          <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>
        </div>
      )}
      <div className="nx-popups">{mention.popup}{shortcodes.popup}{commands.popup}</div>
      <ScheduledChip conversationId={conversationId} />
      <div className="nx-composer ds-glass" data-text={text ? '' : undefined}>
        <input ref={fileRef} type="file" multiple hidden onChange={(e) => { stageFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
        <div className="nx-plus" ref={plusRef}>
          <IconButton label={extrasOpen ? 'Close' : 'Add a file, poll or plan'} className="nx-more-btn" data-testid="composer-more" aria-haspopup="menu" aria-expanded={extrasOpen} disabled={off} onClick={() => setExtrasOpen((o) => !o)}>
            <Icon name="plus" size={20} />
          </IconButton>
          {extrasOpen && (
            <div className="nx-plus-menu" role="menu" aria-label="Add to your message" onClick={() => setExtrasOpen(false)}>
              <button type="button" role="menuitem" className="ds-menu-item" data-testid="attach-button" onClick={() => fileRef.current?.click()}><Icon name="paperclip" size={18} />Photo or file</button>
              <button type="button" role="menuitem" className="ds-menu-item" data-testid="poll-create" onClick={() => setPollOpen(true)}><PollGlyph size={18} />Poll</button>
              <button type="button" role="menuitem" className="ds-menu-item" data-testid="plan-create" onClick={() => setPlanOpen(true)}><CalendarGlyph size={18} />Plan</button>
            </div>
          )}
        </div>
        <textarea
          ref={taRef}
          data-testid="message-input"
          disabled={off}
          rows={1}
          placeholder={placeholder}
          aria-label="Message"
          aria-autocomplete="list"
          aria-activedescendant={mention.activeDescendant ?? shortcodes.activeDescendant ?? commands.activeDescendant}
          value={text}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onSelect={(e) => setSelected(e.currentTarget.selectionEnd > e.currentTarget.selectionStart)}
          onBlur={() => setSelected(false)}
        />
        <div className="nx-composer-tools">
          <Popover placement="top-end" open={emojiOpen} onOpenChange={setEmojiOpen}
            trigger={(p) => <IconButton label="Insert emoji" data-testid="emoji-button" disabled={off} {...p}><Icon name="smile" size={20} /></IconButton>}>
            <div className="nx-picker"><EmojiPicker onPick={(emoji) => insertAtCaret(emoji)} onClose={() => setEmojiOpen(false)} /></div>
          </Popover>
          {gifsOn && (
            <Popover placement="top-end" open={gifOpen} onOpenChange={setGifOpen}
              trigger={(p) => <IconButton label="Insert GIF" data-testid="gif-button" disabled={off} {...p}><span className="nx-gif-label" aria-hidden="true">GIF</span></IconButton>}>
              <div className="nx-picker"><GifPicker onPick={sendGif} onClose={() => setGifOpen(false)} /></div>
            </Popover>
          )}
          <VoiceRecorder conversationId={conversationId} disabled={off} />
        </div>
        <HoldSendButton
          canSend={canSend || (!!editing && body.length > 0)}
          canSchedule={!!text.trim() && !off && editing === null && staged.length === 0}
          title={slowLeft > 0 ? `${slowKind === 'flood' ? 'Too fast' : 'Slow mode'}: ${slowLeft}s` : 'Send'}
          onSend={() => send()}
          onHold={() => setWheelOpen(true)}
        />
        {wheelOpen && (
          <ScheduleWheel conversationId={conversationId} body={text} onClose={closeWheel}
            top={<FxPicker owner={appState.me?.role === 'owner'} onPick={(fx) => { setWheelOpen(false); if (fx) send(fx) }} />}
            onScheduled={() => { setText(''); setNotice(null); stopTyping() }} />
        )}
      </div>
      <div className="nx-hints">
        <div role="group" aria-label="Formatting" className="nx-format" data-show={selected ? '' : undefined}>
          <IconButton label="Bold (Ctrl+B)" size="sm" data-testid="format-bold" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapSelection('**')}><b>B</b></IconButton>
          <IconButton label="Italic (Ctrl+I)" size="sm" data-testid="format-italic" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapSelection('*')}><i>I</i></IconButton>
          <IconButton label="Code (Ctrl+E)" size="sm" data-testid="format-code" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapSelection('`')}><code>{'</>'}</code></IconButton>
        </div>
        <span className="nx-hint-text">{selected ? '' : `${text ? 'Shift+Enter for a new line' : ''}${slowHint}`.replace(/^ · /, '')}</span>
        {text.length >= COUNT_FROM && <span className={counterClass} data-testid="composer-count">{text.length}/{MAX_BODY}</span>}
      </div>
      {planOpen && <PlanDialog conversationId={conversationId} onClose={() => setPlanOpen(false)} />}
      {pollOpen && <PollDialog conversationId={conversationId} onClose={() => setPollOpen(false)} />}
      {dragging && dropHost && createPortal(<div className="nx-drop ds-glass" aria-hidden="true">Drop to upload</div>, dropHost)}
    </div>
  )
}
