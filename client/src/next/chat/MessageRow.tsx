import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type TouchEvent, type ReactNode, type CSSProperties } from 'react'
import { Avatar, Bubble, Button, Dialog, Icon, IconButton, Popover, Tooltip, cx } from '../../ds'
import type { BubbleProps } from '../../ds'
import { actions } from '../../actions'
import { adminApi } from '../../adminApi'
import { gifSrc, retryGif } from '../../gifApi'
import { selection, useSelection } from '../../selection'
import { formatTime } from '../../format'
import { nameIn, presenceState } from '../../conv'
import { renderMarkdown } from '../../markdown'
import { setPinned } from '../../featureActions'
import { EmojiGlyph } from '../../customEmoji'
import { quickReactions, recordEmojiUse } from '../../lib/frecency'
import type { Attachment, Conversation, Me, Message } from '../../types'
import { canModerate, isStaff } from '../../components/admin/access'
import { AudioPlayer } from '../../components/AudioPlayer'
import { UserLink } from '../../components/UserLink'
import { VerifiedTick } from '../../components/VerifiedTick'
import { RoleBadge } from '../../components/RoleBadge'
import { WealthTag } from '../../components/WealthTag'
import { SEND_FX, SendFx } from './SendFx'
import { CustomRoleBadges, nameColorProps, safeColor } from '../../components/roles/CustomRoleBadges'
import { ReceiptTicks } from '../../components/ReceiptTicks'
import { PollCard } from '../../components/PollCard'
import { EmojiPicker, ForwardDialog, Lightbox, ReactorsDialog } from './later'
import { EditedButton } from '../../components/chat/EditHistory'
import { DeletedContent } from '../../components/chat/DeletedContent'
import { SuggestionVotes } from '../../components/chat/SuggestionVotes'
import { openReplies } from '../../components/chat/openReplies'
import type { Trail } from './units'
import { BookmarkGlyph, CopyGlyph, ForwardGlyph, LinkGlyph } from '../shell/icons'
import { FloatMenu, type Anchor, type MenuItemDef } from '../shell/FloatMenu'

/** Phones use the bottom-sheet menu; everything wider gets a menu at the pointer that never leaves the screen. */
const phoneLayout = () => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 600px)').matches
import { useLongPress } from '../../components/chat/MessageMenu'
import { ReportMessageButton } from '../../components/moderation/ReportMessage'
import { canPinIn, reactorNames } from '../../components/MessageExtras'
import { copyToClipboard, dispatchQuote, errorMessage, fullTime, messageLink, setBookmark, setStar, useSafeToast } from './parts'

export type Position = NonNullable<BubbleProps['position']>

/** A message that can melt into its neighbours in a gooey BubbleGroup: plain text, nothing hanging off it. */
export function isSimple(m: Message): boolean {
  return (
    m.id > 0 &&
    !!m.body &&
    !m.deleted &&
    !m.attachment &&
    !m.poll &&
    !m.replyTo &&
    m.reactions.length === 0 &&
    !m.pinned &&
    !m.forwarded &&
    !m.starred &&
    !m.editedAt &&
    !m.command &&
    !m.moderation?.hidden &&
    !m.failed &&
    !m.pending &&
    (m.replyCount ?? 0) === 0 &&
    !m.votes
  )
}

interface Props {
  msg: Message
  first: boolean
  position: Position
  me: Me
  conv: Conversation
  onReply: (m: Message) => void
  quoted?: Message
  live?: boolean
  jump?: boolean
  readOnly?: boolean
  /** Drawn above a reply: the original again, or only the line that joins it to the message above. */
  trail?: Trail
  /** Shown in the replies view, over the chat that already shows the same message. */
  inThread?: boolean
  /** Set by ds BubbleGroup when this row sits in a gooey run. */
  gooIndex?: number
}

type MenuAction =
  | 'reply' | 'react' | 'copy' | 'quote' | 'link' | 'star' | 'bookmark' | 'pin' | 'forward' | 'replies'
  | 'reactions' | 'edit' | 'hide' | 'delete' | 'select' | 'purge' | 'report'

function quoteText(r: NonNullable<Message['replyTo']>): string {
  if (r.deleted) return 'Message deleted'
  if (r.body) return r.body
  if (r.hasAttachment) return 'Attachment'
  return 'Message unavailable'
}

function AttachmentView({ attachment, onOpenImage, ghost }: { attachment: Attachment; onOpenImage: () => void; ghost: boolean }) {
  if (attachment.type.startsWith('audio/')) return <AudioPlayer src={attachment.url} name={attachment.name} />
  if (attachment.type.startsWith('image/')) {
    const m = /^GIF (\d{1,4})x(\d{1,4})$/.exec(attachment.name)
    return (
      <button type="button" className="nx-attach-image" data-testid={ghost ? undefined : 'attach-image'} aria-label={`Open image ${attachment.name}`} onClick={onOpenImage}>
        {m ? (
          <img src={gifSrc(attachment.url)} onError={(e) => retryGif(e.currentTarget, attachment.url)} alt="GIF" loading="lazy" decoding="async" referrerPolicy="no-referrer" width={+m[1]} height={+m[2]} style={{ aspectRatio: `${m[1]} / ${m[2]}` }} />
        ) : (
          <img src={attachment.url} alt={attachment.name} loading="lazy" decoding="async" />
        )}
      </button>
    )
  }
  return (
    <a className="nx-attach-file" href={attachment.url} target="_blank" rel="noopener noreferrer" download={attachment.name}>
      <Icon name="paperclip" size={14} />
      <span>{attachment.name}</span>
    </a>
  )
}

/** iMessage-style reply: the original again as an outlined bubble on its author's side of the chat, with a line that
    runs across and down into the reply. Tapping it opens the replies. */
function ReplyTrail({ kind, msg, quoted, mine, me, conv, ghost, onOpen }: { kind: Trail; msg: Message; quoted?: Message; mine: boolean; me: Me; conv: Conversation; ghost: boolean; onOpen: () => void }) {
  const r = msg.replyTo!
  const fromMe = r.author.id === me.id
  const who = fromMe ? 'you' : nameIn(conv, r.author.id, r.author.displayName)
  const line = <i className="nx-trail-line" aria-hidden="true" />
  if (kind !== 'quote') return <div className="nx-trail nx-trail--line" data-side={mine ? 'me' : 'them'} data-from={mine === (kind === 'line') ? 'me' : 'them'}><span className="sr-only">Reply to {who}</span>{line}</div>
  const live = quoted ? { ...r, body: quoted.body, deleted: quoted.deleted, hasAttachment: !!quoted.attachment } : r
  const pic = !live.deleted && !live.body && quoted?.attachment?.type.startsWith('image/') ? quoted.attachment : null
  const faces = !fromMe && conv.type !== 'dm' && r.author.id !== msg.userId // answering yourself: the name is already above
  const face = quoted?.author ?? conv.members.find((m) => m.id === r.author.id)
  return (
    <div className="nx-trail" data-side={mine ? 'me' : 'them'} data-from={fromMe ? 'me' : 'them'}>
      <div className={cx('nx-trail-in', faces && 'nx-trail-in--face')}>
        {faces && <span className="nx-trail-name">{who}</span>}
        {faces && <Avatar name={r.author.displayName} src={face?.avatarUrl ?? undefined} color={face?.avatarColor} size="sm" className="nx-trail-face" />}
        <button type="button" className={cx('nx-trail-bubble', pic && 'nx-trail-bubble--pic')} data-testid={ghost ? undefined : 'reply-quote'} aria-label={`Reply to ${who}: ${quoteText(live)}. Show replies`} onClick={onOpen}>
          {pic ? <img src={gifSrc(pic.url)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : quoteText(live)}
        </button>
        {line}
      </div>
    </div>
  )
}

function MessageRowImpl({ msg, first, position, me, conv, onReply, quoted, live, jump, readOnly = false, gooIndex, trail, inThread = false }: Props) {
  const mine = msg.userId === me.id
  const toast = useSafeToast()
  const sel = useSelection()
  const selecting = sel.convId === conv.id && msg.id > 0
  const selected = selecting && sel.ids.has(msg.id)
  const pending = !!msg.pending
  const failed = !!msg.failed
  const [isNew] = useState(!!live)
  const [ghost, setGhost] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState(msg.body)
  const [menuOpen, setMenuOpen] = useState(false)
  const [moreView, setMoreView] = useState(false)
  const [floatAt, setFloatAt] = useState<Anchor | null>(null)
  useEffect(() => { if (!floatAt && !menuOpen) setMoreView(false) }, [floatAt, menuOpen])
  useEffect(() => { if (!floatAt && !menuOpen) setMoreView(false) }, [floatAt, menuOpen])
  const [reactOpen, setReactOpen] = useState(false)
  const [reactFull, setReactFull] = useState(false)
  const [place, setPlace] = useState<'top' | 'bottom'>('bottom')
  const [forwardOpen, setForwardOpen] = useState(false)
  const [reactorsOpen, setReactorsOpen] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [confirm, setConfirm] = useState<null | 'delete' | 'purge'>(null)
  const [error, setError] = useState<string | null>(null)
  const [bump, setBump] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const reportRef = useRef<HTMLSpanElement>(null)

  const isAdmin = isStaff(me.role)
  const hiddenForMe = !!msg.moderation?.hidden && !isAdmin && !mine
  const gone = !!msg.deleted || hiddenForMe
  const canChange = mine && !msg.deleted && !pending && !failed && !readOnly
  const hasActions = (!msg.deleted || canModerate(me, msg.author, 'delete_messages')) && !pending && !failed && !editing && !ghost
  const canPin = canPinIn(conv) && !readOnly

  // Ghost detection: ds BubbleGroup renders children twice (goo background layer + crisp layer).
  useLayoutEffect(() => {
    if (gooIndex !== undefined && rootRef.current?.closest('.ds-bubble-layer--bg')) setGhost(true)
  }, [gooIndex])
  useLayoutEffect(() => {
    if (!ghost) return
    rootRef.current?.querySelectorAll('[data-testid]').forEach((n) => n.removeAttribute('data-testid'))
    rootRef.current?.removeAttribute('data-testid')
    rootRef.current?.removeAttribute('id')
    rootRef.current?.setAttribute('aria-hidden', 'true')
  })

  // Crossfade the body when it is deleted/hidden/edited.
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return }
    setBump(true)
    const t = window.setTimeout(() => setBump(false), 260)
    return () => window.clearTimeout(t)
  }, [gone, msg.editedAt])

  const run = async (fn: () => Promise<void>) => {
    setError(null)
    try { await fn() } catch (err) { setError(errorMessage(err)) }
  }

  const choosePlace = () => {
    const row = rootRef.current
    const list = row?.closest('[data-testid="message-list"], [data-list]')
    if (!row || !list) return
    setPlace(row.getBoundingClientRect().top - list.getBoundingClientRect().top > 320 ? 'top' : 'bottom')
  }
  const openMenu = () => {
    setReactOpen(false)
    if (!phoneLayout()) { const el = rootRef.current?.querySelector<HTMLElement>('[data-testid="message-more"]') ?? rootRef.current; if (el) setFloatAt(el); return }
    choosePlace(); setMenuOpen(true)
  }
  const openReact = () => { choosePlace(); setMenuOpen(false); setReactFull(false); setReactOpen(true) }

  const startEdit = () => { setMenuOpen(false); setEditText(msg.body); setEditing(true) }
  const cancelEdit = () => { setEditing(false); setEditText(msg.body) }
  const saveEdit = async () => {
    const body = editText.trim()
    if (!body) return
    if (body === msg.body) { setEditing(false); return }
    await run(async () => { await actions.editMessage(conv.id, msg.id, body); setEditing(false) })
  }
  const onEditKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void saveEdit() }
    else if (e.key === 'Escape') { e.preventDefault(); cancelEdit() }
  }

  const toggleReaction = (emoji: string) => {
    setReactOpen(false)
    setMenuOpen(false)
    if (readOnly) return
    void run(() => actions.toggleReaction(conv.id, msg.id, emoji))
  }

  const togglePin = async () => {
    try { await setPinned(conv.id, msg.id, !msg.pinned) } catch (err) { toast(errorMessage(err), { tone: 'danger' }) }
  }

  const doDelete = async (kind: 'delete' | 'purge') => {
    setConfirm(null)
    if (kind === 'purge') {
      try { await adminApi.purgeMessage(msg.id); toast('Deleted permanently', { tone: 'success' }) } catch (err) { toast(errorMessage(err), { tone: 'danger' }) }
      return
    }
    if (readOnly || !mine) {
      try { await adminApi.deleteMessage(msg.id); toast('Message deleted', { tone: 'success' }) } catch (err) { toast(errorMessage(err), { tone: 'danger' }) }
      return
    }
    await run(() => actions.deleteMessage(conv.id, msg.id))
  }

  const runAction = (a: MenuAction) => {
    setMenuOpen(false)
    switch (a) {
      case 'reply': onReply(msg); break
      case 'react': openReact(); break
      case 'copy': void copyToClipboard(msg.body).then((ok) => toast(ok ? 'Message copied' : 'Could not copy', { tone: ok ? 'success' : 'danger' })); break
      case 'quote': dispatchQuote(conv.id, msg.body); break
      case 'link': void copyToClipboard(messageLink(msg.id)).then((ok) => toast(ok ? 'Link copied' : 'Could not copy', { tone: ok ? 'success' : 'danger' })); break
      case 'star': void setStar(msg, !msg.starred).then(() => toast(msg.starred ? 'Removed from starred' : 'Starred', { tone: 'success' }), (e) => toast(errorMessage(e), { tone: 'danger' })); break
      case 'bookmark': void setBookmark(msg, !msg.bookmarked).then(() => toast(msg.bookmarked ? 'Removed from Saved' : 'Saved', { tone: 'success' }), (e) => toast(errorMessage(e), { tone: 'danger' })); break
      case 'pin': void togglePin(); break
      case 'forward': setForwardOpen(true); break
      case 'replies': openReplies(conv.id, msg.id); break
      case 'reactions': setReactorsOpen(true); break
      case 'edit': startEdit(); break
      case 'hide': void (async () => {
        const hidden = !msg.moderation?.hidden
        try { await adminApi.setMessageHidden(msg.id, hidden); toast(hidden ? 'Message hidden' : 'Message unhidden', { tone: 'success' }) } catch (err) { toast(errorMessage(err), { tone: 'danger' }) }
      })(); break
      case 'select': selection.start(conv.id, msg.id); break
      case 'delete': setConfirm('delete'); break
      case 'purge': setConfirm('purge'); break
      case 'report': reportRef.current?.querySelector<HTMLButtonElement>('[data-testid="message-report"]')?.click(); break
    }
  }

  // Touch: long-press opens the menu; right-click does too.
  const longPress = useLongPress(() => { if (hasActions) openMenu() })
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element
    if (!hasActions || !rootRef.current?.contains(target)) return
    if (target.closest?.('a,input,textarea,audio,video,[contenteditable="true"],.nx-chip')) return
    e.preventDefault()
    // Desktop: the menu opens where you clicked and always stays fully on screen. Phones keep the bottom sheet.
    if (!phoneLayout()) { setReactOpen(false); setMenuOpen(false); setFloatAt({ x: e.clientX, y: e.clientY }); return }
    openMenu()
  }

  // Swipe to reply (touch).
  const replyRef = useRef(() => {})
  replyRef.current = () => { if (hasActions && !readOnly) onReply(msg) }
  useEffect(() => {
    const el = rootRef.current
    const col = el?.querySelector<HTMLElement>('.nx-col')
    if (!el || !col || !hasActions || readOnly) return
    const dir = mine ? -1 : 1
    const TH = 60
    let sx = 0, sy = 0, mode: 'idle' | 'pending' | 'swipe' | 'scroll' = 'idle', armed = false
    // Vertical drags are always scrolls: the browser starts scrolling at once instead of waiting for this listener
    // on every touchmove (that wait made phone scrolling sticky and janky). Sideways drags still reach the handler.
    el.style.touchAction = 'pan-y'
    const reset = () => { col.style.transition = 'transform .18s ease-out'; col.style.transform = ''; mode = 'idle'; armed = false }
    const start = (e: globalThis.TouchEvent) => {
      if (e.touches.length !== 1 || (e.target as Element).closest?.('input,textarea,audio,video,[contenteditable="true"],.md-code,.nx-pop')) { mode = 'scroll'; return }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; mode = 'pending'; armed = false; col.style.transition = ''
    }
    const move = (e: globalThis.TouchEvent) => {
      if (mode === 'idle' || mode === 'scroll') return
      const raw = e.touches[0].clientX - sx
      const dy = e.touches[0].clientY - sy
      const dx = raw * dir
      if (mode === 'pending') {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(raw)) { mode = 'scroll'; return }
        if (Math.abs(raw) < 14 || Math.abs(raw) < Math.abs(dy) * 2) return
        if (dx <= 0) { mode = 'scroll'; return }
        mode = 'swipe'
      }
      const pull = Math.min(dx, TH * 1.6)
      col.style.transform = `translateX(${dir * (pull <= TH ? pull : TH + (pull - TH) * 0.35)}px)`
      const now = dx >= TH
      if (now !== armed) { armed = now; if (armed) navigator.vibrate?.(8) }
    }
    const end = () => { if (mode === 'swipe' && armed) replyRef.current(); reset() }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', end)
      col.style.transform = ''
      el.style.touchAction = ''
    }
  }, [hasActions, mine, msg.id, readOnly])

  // Long-press on a reaction chip shows who reacted.
  const chipTimer = useRef<number | undefined>(undefined)
  const chipFired = useRef(false)
  const chipTouch = {
    onTouchStart: () => { chipFired.current = false; window.clearTimeout(chipTimer.current); chipTimer.current = window.setTimeout(() => { chipFired.current = true; setReactorsOpen(true) }, 500) },
    onTouchMove: () => window.clearTimeout(chipTimer.current),
    onTouchEnd: (e: TouchEvent<HTMLButtonElement>) => { window.clearTimeout(chipTimer.current); if (chipFired.current) { e.preventDefault(); chipFired.current = false } },
    onContextMenu: (e: MouseEvent<HTMLButtonElement>) => { e.preventDefault(); e.stopPropagation(); setReactorsOpen(true) },
  }
  useEffect(() => () => window.clearTimeout(chipTimer.current), [])

  const nameOf = (id: number) => (id === me.id ? 'You' : nameIn(conv, id, 'Someone who left'))
  const t = (id: string) => (ghost ? undefined : id)
  const author = msg.author
  const nc = nameColorProps(author)
  const authorName = nameIn(conv, msg.userId, author.displayName)
  const mediaOnly = !!msg.attachment?.type.startsWith('image/') && !msg.body && !msg.poll && !msg.deleted && !hiddenForMe
  // Shop looks. Polls and files in other people's bubbles use theme colours inside, so those keep the normal bubble.
  const tint = !gone && !mediaOnly && (mine || (!msg.poll && !msg.attachment)) ? safeColor(author.bubbleColor) : null
  const fxId = msg.fx ?? author.sendFx
  const sendFx = fxId && SEND_FX.includes(fxId) ? fxId : null
  const mentioned = (msg.mentions ?? []).includes(me.id)
  const fxCard = msg.command && !gone ? msg.command : undefined

  const bubbleInner: ReactNode = (
    <>
      {msg.deleted ? (
        <div className="nx-body nx-deleted" data-testid={t('message-body')}>
          <em>Message deleted</em>
          {!ghost && <DeletedContent messageId={msg.id} me={me} />}
        </div>
      ) : hiddenForMe ? (
        <div className="nx-body nx-hidden-note" data-testid={t('moderated-notice')}><em>Message hidden by moderation</em></div>
      ) : (
        <>
          {msg.moderation?.hidden && <span className="nx-hidden-tag" data-testid={t('hidden-tag')}>{isAdmin ? 'Hidden' : 'Hidden from others by moderation'}</span>}
          {msg.moderation?.status === 'pending' && mine && <span className="nx-checking" data-testid={t('moderation-pending')} title="Checking…" aria-label="Checking…"><Icon name="clock" size={11} /></span>}
          {msg.body && !msg.poll && (
            <div className={cx('nx-body', fxCard && `nx-fx nx-fx-${fxCard}`)} data-testid={t('message-body')} data-command={fxCard}>
              {msg.command === 'shrug' ? msg.body : renderMarkdown(msg.body, me.username, conv.id)}
            </div>
          )}
        </>
      )}
      {msg.poll && !msg.deleted && (readOnly ? <div inert><PollCard msg={msg} poll={msg.poll} conv={conv} me={me} /></div> : <PollCard msg={msg} poll={msg.poll} conv={conv} me={me} />)}
      {msg.attachment && !msg.deleted && <AttachmentView attachment={msg.attachment} ghost={ghost} onOpenImage={() => setLightboxOpen(true)} />}
      {msg.editedAt && !msg.deleted && <span className="nx-edited"><EditedButton msg={msg} me={me} /></span>}
    </>
  )

  const items: { id: MenuAction; label: string; icon?: ReactNode; danger?: boolean; hide?: boolean; more?: boolean }[] = msg.deleted
    ? [{ id: 'purge', label: 'Delete permanently', icon: <Icon name="trash" size={16} />, danger: true, hide: !(msg.id > 0 && canModerate(me, msg.author, 'delete_messages')) }]
    : readOnly
      ? [
          { id: 'copy', label: 'Copy text', hide: !msg.body.trim() },
          { id: 'reactions', label: 'Who reacted', icon: <Icon name="smile" size={16} />, hide: msg.reactions.length === 0 },
          { id: 'hide', label: msg.moderation?.hidden ? 'Unhide (staff)' : 'Hide (staff)', icon: <Icon name="eye" size={16} />, hide: !canModerate(me, msg.author, 'hide_messages') },
          { id: 'delete', label: 'Delete (staff)', icon: <Icon name="trash" size={16} />, danger: true, hide: !canModerate(me, msg.author, 'delete_messages') },
          { id: 'select', label: 'Select…', icon: <Icon name="check" size={16} />, hide: !canModerate(me, msg.author, 'delete_messages') },
        ]
      : [
          { id: 'reply', label: 'Reply', icon: <Icon name="reply" size={16} /> },
          { id: 'react', label: 'React', icon: <Icon name="smile" size={16} /> },
          { id: 'edit', label: 'Edit', icon: <Icon name="edit" size={16} />, hide: !mine },
          { id: 'copy', label: 'Copy text', icon: <CopyGlyph size={16} />, hide: !msg.body.trim() },
          { id: 'forward', label: 'Forward', icon: <ForwardGlyph size={16} /> },
          { id: 'pin', label: msg.pinned ? 'Unpin' : 'Pin', icon: <Icon name="pin" size={16} />, hide: !canPin },
          { id: 'bookmark', label: msg.bookmarked ? 'Remove from Saved' : 'Save', icon: <BookmarkGlyph size={16} /> },
          { id: 'quote', label: 'Quote', icon: <Icon name="chat" size={16} />, hide: !msg.body.trim(), more: true },
          { id: 'link', label: 'Copy link', icon: <LinkGlyph size={16} />, more: true },
          { id: 'star', label: msg.starred ? 'Unstar' : 'Star', icon: <Icon name="star" size={16} />, more: true },
          { id: 'replies', label: `View ${msg.replyCount ?? 0} ${(msg.replyCount ?? 0) === 1 ? 'Reply' : 'Replies'}`, icon: <Icon name="chat" size={16} />, hide: !(msg.replyCount ?? 0) || inThread, more: true },
          { id: 'reactions', label: 'Who reacted', icon: <Icon name="smile" size={16} />, hide: msg.reactions.length === 0, more: true },
          { id: 'select', label: 'Select…', icon: <Icon name="check" size={16} />, more: true },
          { id: 'hide', label: msg.moderation?.hidden ? 'Unhide (staff)' : 'Hide (staff)', icon: <Icon name="eye" size={16} />, hide: mine || !canModerate(me, msg.author, 'hide_messages'), more: true },
          { id: 'delete', label: mine ? 'Delete' : 'Delete (staff)', icon: <Icon name="trash" size={16} />, danger: true, hide: !mine && !canModerate(me, msg.author, 'delete_messages') },
          { id: 'report', label: 'Report', icon: <Icon name="flag" size={16} />, danger: true, hide: mine || conv.globalKind === 'court' },
        ]
  // The menu opens on what people use daily; the rest sits behind "More".
  const shown = items.filter((i) => !i.hide)
  const extra = shown.filter((i) => i.more)
  const visible = moreView ? extra : shown.filter((i) => !i.more)
  const toggleMore = { label: moreView ? 'Back' : 'More', icon: <Icon name={moreView ? 'chevron-left' : 'more'} size={16} /> }
  const showQuick = !msg.deleted && msg.kind !== 'system' && !readOnly
  const placement = `${place}-${mine ? 'end' : 'start'}` as const

  const showReplies = !gone && !pending && !failed && (msg.replyCount ?? 0) > 0 && !readOnly && !inThread
  const lastOfRun = position === 'single' || position === 'last'
  const showTick = mine && !first && !pending && lastOfRun
  const quiet = mine && conv.type === 'dm' // you know who you are

  return (
    <div
      ref={rootRef}
      id={inThread ? undefined : `message-${msg.id}`}
      className={cx('nx-msg', mine ? 'nx-msg--me' : 'nx-msg--them', mentioned && 'nx-msg--mentioned', pending && 'nx-msg--pending', failed && 'nx-msg--failed', ghost && 'nx-msg--ghost', selecting && 'nx-msg--selecting', selected && 'nx-msg--selected', tint && 'nx-msg--tint')}
      style={tint ? ({ '--nx-bub': tint } as CSSProperties) : undefined}
      data-sendfx={isNew && sendFx ? sendFx : undefined}
      data-testid="message-item"
      data-message-id={msg.id}
      data-new={isNew ? '' : undefined}
      data-bump={bump ? '' : undefined}
      data-jump={jump ? '' : undefined}
      aria-selected={selecting ? selected : undefined}
      onClickCapture={selecting && !ghost ? (e) => { e.preventDefault(); e.stopPropagation(); selection.toggle(msg.id) } : undefined}
      onContextMenu={ghost ? undefined : onContextMenu}
      {...(ghost ? {} : longPress)}
    >
      {!mine && (
        <div className="nx-gutter">
          {first ? (
            <UserLink userId={msg.userId} name={author.displayName} variant="avatar" testid="message-author-avatar">
              <Avatar name={author.displayName} src={author.avatarUrl ?? undefined} size="sm" status={author.online ? presenceState(author) : undefined} color={author.avatarColor} effect={(author as { pfpEffect?: string }).pfpEffect} />
            </UserLink>
          ) : (
            <Tooltip text={fullTime(msg.createdAt)}><time className="nx-gutter-time" dateTime={new Date(msg.createdAt).toISOString()}>{formatTime(msg.createdAt)}</time></Tooltip>
          )}
        </div>
      )}

      <div className={cx('nx-col', trail === 'quote' && 'nx-col--quote')}>
        {first && (
          <div className="nx-head">
            {!quiet && <><UserLink userId={msg.userId} name={author.displayName} className={cx('nx-author', nc.className)} style={nc.style} testid="message-author">{authorName}</UserLink>
            <VerifiedTick verified={author.verified} />
            <RoleBadge role={author.role} />
            <CustomRoleBadges roles={author.customRoles} max={2} />
            <WealthTag wealth={author.wealth} />
            {author.title && <span className="nx-title" data-testid="message-title">{author.title}</span>}</>}
            <Tooltip text={fullTime(msg.createdAt)}><time className="nx-time" dateTime={new Date(msg.createdAt).toISOString()}>{formatTime(msg.createdAt)}</time></Tooltip>
            {pending && <span data-testid={t('message-pending')} aria-label="Sending" title="Sending"><Icon name="clock" size={12} /></span>}
            {mine && !pending && !ghost && lastOfRun && <ReceiptTicks msg={msg} conv={conv} me={me} />}
          </div>
        )}
        {(msg.pinned || msg.forwarded || msg.starred) && (
          <div className="nx-tags">
            {msg.pinned && <span className="nx-tag" data-testid={t('pinned-label')}><Icon name="pin" size={11} /> Pinned</span>}
            {msg.forwarded && <span className="nx-tag" data-testid={t('forwarded-label')}>Forwarded</span>}
            {msg.starred && <span className="nx-tag" data-testid={t('starred-label')}><Icon name="star" size={11} /> Starred</span>}
          </div>
        )}

        {editing ? (
          <div className="nx-edit">
            <textarea className="ds-input" data-testid="edit-input" aria-label="Edit message" value={editText} autoFocus rows={2} onChange={(e) => setEditText(e.target.value)} onKeyDown={onEditKey} />
            <div className="nx-edit-actions">
              <Button size="sm" variant="ghost" data-testid="message-edit-cancel" onClick={cancelEdit}>Cancel</Button>
              <Button size="sm" data-testid="message-edit-save" disabled={!editText.trim()} onClick={() => void saveEdit()}>Save</Button>
            </div>
            <div className="nx-edit-hint">Enter to save · Shift+Enter for a new line · Esc to cancel</div>
          </div>
        ) : (
          <>
          {trail && msg.replyTo && <ReplyTrail kind={trail} msg={msg} quoted={quoted} mine={mine} me={me} conv={conv} ghost={ghost}
            onOpen={() => (readOnly ? void actions.jumpTo(conv.id, msg.replyTo!.id).catch(() => toast('That message is no longer available', { tone: 'warn' })) : openReplies(conv.id, msg.replyTo!.id))} />}
          <Bubble from={mine ? 'me' : 'them'} position={position} gooIndex={gooIndex} className={cx(mediaOnly && 'nx-media')}>
            {bubbleInner}
          </Bubble>
          {isNew && !ghost && sendFx && <SendFx fx={sendFx} />}
          </>
        )}

        {!readOnly && !ghost && <SuggestionVotes msg={msg} conv={conv} me={me} />}

        {!gone && msg.reactions.length > 0 && !ghost && (
          <div className="nx-reactions">
            {msg.reactions.map((r) => {
              const reacted = r.userIds.includes(me.id)
              const who = reactorNames(r.userIds, nameOf)
              return (
                <Tooltip key={r.emoji} text={`${who} reacted with ${r.emoji}`}>
                  <button type="button" data-testid="reaction-chip" className={cx('nx-chip', reacted && 'nx-chip--mine')}
                    aria-label={readOnly ? `${r.emoji} ${r.count}. ${who}.` : `${r.emoji} ${r.count}. ${who}. ${reacted ? 'Remove your reaction' : 'Add your reaction'}`}
                    aria-pressed={reacted} disabled={pending || failed} onClick={() => toggleReaction(r.emoji)} {...chipTouch}>
                    <span aria-hidden="true"><EmojiGlyph emoji={r.emoji} /></span>
                    <span aria-hidden="true">{r.count}</span>
                  </button>
                </Tooltip>
              )
            })}
          </div>
        )}

        {(showReplies || showTick) && !ghost && (
          <div className="nx-foot">
            {showReplies && <button type="button" className="nx-link" data-testid="message-replies" onClick={() => openReplies(conv.id, msg.id)}>{msg.replyCount} {msg.replyCount === 1 ? 'Reply' : 'Replies'}</button>}
            {showTick && <ReceiptTicks msg={msg} conv={conv} me={me} />}
          </div>
        )}

        {failed && (
          <div className="nx-failed" role="alert" data-testid="message-failed">
            <span>{msg.error ?? 'Not sent. Check your connection.'}</span>
            <Button size="sm" variant="secondary" data-testid="message-retry" onClick={() => msg.clientId && void actions.retrySend(msg.clientId)}>Retry</Button>
            <Button size="sm" variant="danger" data-testid="message-discard" onClick={() => msg.clientId && actions.discardFailed(msg.clientId)}>Delete</Button>
          </div>
        )}
        {error && <div className="nx-msg-error">{error}</div>}
      </div>

      {hasActions && (
        <div className="nx-actions ds-glass" role="toolbar" aria-label="Message actions" data-testid="message-actions" data-open={menuOpen || reactOpen || floatAt ? '' : undefined}>
          {!readOnly && (
            <Popover placement={placement} open={reactOpen} onOpenChange={(o) => { if (o) choosePlace(); setReactOpen(o); if (o) setReactFull(false) }}
              trigger={(p) => <IconButton label="React" size="sm" data-testid="message-react" {...p}><Icon name="smile" size={16} /></IconButton>}>
              <div data-testid="reaction-popover" className="nx-pop nx-picker">
                {reactFull ? (
                  <EmojiPicker onPick={toggleReaction} onClose={() => setReactOpen(false)} />
                ) : (
                  <div className="nx-quick" role="group" aria-label="Pick a reaction">
                    {quickReactions().map((e) => (
                      <button key={e} type="button" data-testid="reaction-option" aria-label={`React with ${e}`} onClick={() => { recordEmojiUse(e); toggleReaction(e) }}>{e}</button>
                    ))}
                    <button type="button" data-testid="reaction-more" aria-label="More reactions" onClick={() => setReactFull(true)}>+</button>
                  </div>
                )}
              </div>
            </Popover>
          )}
          {!readOnly && <IconButton label="Reply" size="sm" data-testid="message-reply" onClick={() => onReply(msg)}><Icon name="reply" size={16} /></IconButton>}
          {!readOnly && !mine && <span ref={reportRef} hidden><ReportMessageButton conversationId={conv.id} messageId={msg.id} /></span>}
          {canChange && <IconButton label="Edit" size="sm" data-testid="message-edit" onClick={startEdit}><Icon name="edit" size={16} /></IconButton>}
          {phoneLayout() ? (
            <Popover placement={placement} role="menu" open={menuOpen} onOpenChange={(o) => { if (o) choosePlace(); setMenuOpen(o) }}
              trigger={(p) => <IconButton label="More actions" size="sm" data-testid="message-more" {...p}><Icon name="more" size={16} /></IconButton>}>
              <div className="nx-pop">
                {showQuick && (
                  <div className="nx-quick" role="group" aria-label="Quick reactions">
                    {quickReactions().map((e) => (
                      <button key={e} type="button" data-testid="quick-react" aria-label={`React ${e}`} onClick={() => { recordEmojiUse(e); toggleReaction(e) }}>{e}</button>
                    ))}
                  </div>
                )}
                <div className="ds-menu">
                  {visible.map((it, i) => (
                    <div key={it.id} style={{ display: 'contents' }}>
                      {(it.id === 'delete' || it.id === 'purge') && i > 0 && <div className="ds-menu-sep" role="separator" />}
                      <button type="button" role="menuitem" data-testid={`msg-action-${it.id}`} className={cx('ds-menu-item', it.danger && 'ds-menu-item--danger')} onClick={() => runAction(it.id)}>
                        {it.icon}{it.label}
                      </button>
                    </div>
                  ))}
                  {extra.length > 0 && <button type="button" role="menuitem" data-testid="msg-more" className="ds-menu-item" onClick={() => setMoreView((v) => !v)}>{toggleMore.icon}{toggleMore.label}</button>}
                </div>
              </div>
            </Popover>
          ) : (
            <IconButton label="More actions" size="sm" data-testid="message-more" aria-haspopup="menu" aria-expanded={!!floatAt}
              onClick={(e) => { const el = e.currentTarget; setReactOpen(false); setFloatAt((a) => (a ? null : el)) }}>
              <Icon name="more" size={16} />
            </IconButton>
          )}
        </div>
      )}

      {!ghost && floatAt && (
        <FloatMenu anchor={floatAt} label="Message actions" onClose={() => setFloatAt(null)}
          header={showQuick ? (
            <div className="nx-quick" role="group" aria-label="Quick reactions">
              {quickReactions().map((e) => (
                <button key={e} type="button" data-testid="quick-react" aria-label={`React ${e}`} onClick={() => { setFloatAt(null); recordEmojiUse(e); toggleReaction(e) }}>{e}</button>
              ))}
            </div>
          ) : undefined}
          items={visible.flatMap((it, i): MenuItemDef[] => [
            ...((it.id === 'delete' || it.id === 'purge') && i > 0 ? [{ id: `sep-${it.id}`, label: '', separator: true }] : []),
            { id: it.id, label: it.label, icon: it.icon, danger: it.danger, testid: `msg-action-${it.id}`, onSelect: () => runAction(it.id) },
          ]).concat(extra.length > 0 ? [{ id: 'more', label: toggleMore.label, icon: toggleMore.icon, testid: 'msg-more', keepOpen: true, onSelect: () => setMoreView((v) => !v) }] : [])}
        />
      )}
      {!ghost && forwardOpen && !readOnly && <ForwardDialog messageId={msg.id} onClose={() => setForwardOpen(false)} />}
      {!ghost && reactorsOpen && <ReactorsDialog msg={msg} conv={conv} me={me} onClose={() => setReactorsOpen(false)} />}
      {!ghost && lightboxOpen && msg.attachment && <Lightbox conversationId={conv.id} messageId={msg.id} onClose={() => setLightboxOpen(false)} />}
      {!ghost && (
        <Dialog open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === 'purge' ? 'Delete permanently?' : 'Delete this message?'}
          actions={<><Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button><Button variant="danger" data-testid="confirm-delete" onClick={() => confirm && void doDelete(confirm)}>{confirm === 'purge' ? 'Delete permanently' : 'Delete'}</Button></>}>
          {confirm === 'purge' ? 'Removes the "Message deleted" placeholder and the copy kept for staff. This cannot be undone.' : 'It will be removed for everyone in this conversation. This cannot be undone.'}
        </Dialog>
      )}
    </div>
  )
}

export const MessageRow = memo(MessageRowImpl)
