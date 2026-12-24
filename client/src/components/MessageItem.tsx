import { gifSrc, retryGif } from '../gifApi'
import { VerifiedTick } from './VerifiedTick'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react'
import { actions } from '../actions'
import { errorMessage } from '../api'
import { adminApi } from '../adminApi'
import { selection, useSelection } from '../selection'
import { formatTime } from '../format'
import { nameIn } from '../conv'
import { renderMarkdown } from '../markdown'
import { setPinned } from '../featureActions'
import type { Attachment, Conversation, Me, Message } from '../types'
import { toast, Tooltip } from '../ui'
import { AudioPlayer } from './AudioPlayer'
import { CustomRoleBadges, nameColorProps } from './roles/CustomRoleBadges'
import { Avatar } from './Avatar'
import { UserLink } from './UserLink'
import { ReactorsDialog } from './chat/ReactorsDialog'
import { FIcon } from './featureIcons'
import { ForwardDialog } from './ForwardDialog'
import { Icon, IconButton } from './Icon'
import { ReceiptTicks } from './ReceiptTicks'
import { ReportMessageButton } from './moderation/ReportMessage'
import { canPinIn, MessageTags, reactorNames, RepliesLink } from './MessageExtras'
import { Bump } from '../motion/Bump'
import { useBump } from '../motion/useBump'
import { PollCard } from './PollCard'
import { EmojiPicker } from './chat/EmojiPicker'
import { EmojiGlyph } from '../customEmoji'
import { Lightbox } from './chat/Lightbox'
import {
  confirmDelete,
  confirmPurge,
  copyText,
  dispatchQuote,
  messageLink,
  MessageMenu,
  toggleBookmark,
  toggleStar,
  useLongPress,
  type MenuAnchor,
  type MessageAction,
} from './chat/MessageMenu'
import './chat/message.css'
import { openReplies } from './chat/RepliesSheet'
import { EditedButton } from './chat/EditHistory' // ---- chatfx ----
import { DeletedContent } from './chat/DeletedContent' // ---- deleted retention ----
import { SuggestionVotes } from './chat/SuggestionVotes' // ---- algo ----
import { quickReactions, recordEmojiUse } from '../lib/frecency' // ---- algo ----
import '../chatfx.css'
// ---- v4:CLIENT-ADMIN imports ----
import { canModerate, isStaff } from './admin/access'
import { RoleBadge } from './RoleBadge'
// ---- end v4:CLIENT-ADMIN imports ----

/** Composer-owned optimistic-send actions (may not exist yet; guarded at call sites). */
const composerActions = actions as unknown as {
  retrySend?: (clientId: string) => unknown
  discardFailed?: (clientId: string) => unknown
}

interface MessageItemProps {
  msg: Message
  first: boolean
  me: Me
  conv: Conversation
  onReply: (msg: Message) => void
  /** The quoted message when it is loaded (live body / deleted state); otherwise the snapshot in msg.replyTo is used. */
  quoted?: Message
  /** Set by ChatView for messages that arrived after the list settled. Read once, at mount (data-new). */
  live?: boolean
  /** ---- spectate ---- staff watching live: no reply, react, pin, forward, edit or vote; menu = copy + staff moderation */
  readOnly?: boolean
}

type ReactMode = 'quick' | 'full' | null

export function MessageItem({ msg, quoted, first, me, conv, onReply, live, readOnly = false }: MessageItemProps) {
  const mine = msg.userId === me.id
  const sel = useSelection()
  const selecting = sel.convId === conv.id && msg.id > 0
  const selected = selecting && sel.ids.has(msg.id)
  const pending = !!msg.pending
  const failed = !!msg.failed
  // Snapshot at mount: only live arrivals enter with motion; history pages do not.
  const [isNew] = useState(!!live)
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState(msg.body)
  const [reactMode, setReactMode] = useState<ReactMode>(null)
  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const [forwardOpen, setForwardOpen] = useState(false)
  const [reactorsOpen, setReactorsOpen] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  /** Pin the hover toolbar to the bubble's outer corner instead of the far edge of the row. */
  const placeToolbar = () => {
    const row = rootRef.current
    const bubble = row?.querySelector<HTMLElement>('.bubble, .msg-body, .attach-image, .poll-card')
    if (!row || !bubble) return
    const r = row.getBoundingClientRect()
    const b = bubble.getBoundingClientRect()
    // Others' messages: the toolbar sits just past the bubble's right edge; your own: just past its left edge.
    const tw = row.querySelector<HTMLElement>('.msg-actions')?.offsetWidth ?? 240
    const room = Math.max(0, r.width - tw - 4) // never past the chat's edges
    row.style.setProperty('--tb-left', `${Math.min(room, Math.max(0, b.right - r.left - 40))}px`)
    row.style.setProperty('--tb-right', `${Math.min(room, Math.max(0, r.right - b.left - 40))}px`)
  }
  const reactBtnRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const reportWrapRef = useRef<HTMLSpanElement>(null)

  // ---- v4:CLIENT-ADMIN ----
  const isAdmin = isStaff(me.role)
  // ---- end v4:CLIENT-ADMIN ----
  // Hidden messages: admins see the body with a tag, everyone else sees a notice (the server blanks the body).
  const hiddenForMe = !!msg.moderation?.hidden && !isAdmin && !mine
  // Bumps when the message is deleted or hidden, so the body crossfades (see data-bump in motion.css).
  const goneBump = useBump(!!msg.deleted || hiddenForMe)
  const canChange = mine && !msg.deleted && !pending && !failed && !readOnly
  const hasActions = (!msg.deleted || canModerate(me, msg.author, 'delete_messages')) && !pending && !failed && !editing
  const canPin = canPinIn(conv) && !readOnly

  const run = async (fn: () => Promise<void>) => {
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const startEdit = () => {
    setReactMode(null)
    setEditText(msg.body)
    setEditing(true)
  }

  const cancelEdit = () => {
    setEditing(false)
    setEditText(msg.body)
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
      e.preventDefault()
      cancelEdit()
    }
  }

  const toggleReaction = (emoji: string) => {
    setReactMode(null)
    if (readOnly) return // ---- spectate ---- spectators never react
    void run(() => actions.toggleReaction(conv.id, msg.id, emoji))
  }

  const runAction = (action: MessageAction) => {
    switch (action) {
      case 'reply':
        setReactMode(null)
        onReply(msg)
        break
      case 'react':
        setReactMode('quick')
        break
      case 'copy':
        void copyText(msg.body, 'Message copied')
        break
      case 'quote':
        dispatchQuote(conv.id, msg.body)
        break
      case 'link':
        void copyText(messageLink(msg.id), 'Link copied')
        break
      case 'star':
        void toggleStar(msg)
        break
      case 'pin':
        void togglePin()
        break
      case 'forward':
        setForwardOpen(true)
        break
      case 'bookmark':
        void toggleBookmark(msg)
        break
      case 'replies':
        openReplies(conv.id, msg.id)
        break
      case 'reactions':
        setReactorsOpen(true)
        break
      case 'edit':
        startEdit()
        break
      case 'hide':
        void (async () => {
          const hidden = !msg.moderation?.hidden
          try {
            await adminApi.setMessageHidden(msg.id, hidden)
            toast.success(hidden ? 'Message hidden' : 'Message unhidden')
          } catch (err) {
            toast.error(errorMessage(err))
          }
        })()
        break
      case 'select':
        selection.start(conv.id, msg.id)
        break
      case 'delete':
        void (async () => {
          if (!(await confirmDelete())) return
          // ---- spectate ---- a spectator deletes as staff (the admin endpoint); everyone else deletes their own
          if (readOnly || !mine) {
            try {
              await adminApi.deleteMessage(msg.id)
              toast.success('Message deleted')
            } catch (err) {
              toast.error(errorMessage(err))
            }
            return
          }
          await run(() => actions.deleteMessage(conv.id, msg.id))
        })()
        break
      case 'purge':
        void (async () => {
          if (!(await confirmPurge())) return
          try {
            await adminApi.purgeMessage(msg.id)
            toast.success('Deleted permanently')
          } catch (err) {
            toast.error(errorMessage(err))
          }
        })()
        break
      case 'report':
        // The report button owns its dialog; clicking it here opens the same dialog (works while hidden on touch).
        reportWrapRef.current?.querySelector<HTMLButtonElement>('[data-testid="message-report"]')?.click()
        break
    }
  }

  const togglePin = async () => {
    try {
      await setPinned(conv.id, msg.id, !msg.pinned)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  // Flip the reaction popover below the message when there is no room above it (first message, short window).
  useLayoutEffect(() => {
    const pop = popoverRef.current
    if (!reactMode || !pop) return
    pop.removeAttribute('data-flip')
    const list = pop.closest('[data-testid="message-list"]')
    const limit = Math.max(list?.getBoundingClientRect().top ?? 0, 0) + 4
    if (pop.getBoundingClientRect().top < limit) pop.setAttribute('data-flip', 'below')
    if (reactMode === 'quick') pop.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }, [reactMode])

  // Close the reaction popover on Escape or a press outside it.
  useEffect(() => {
    if (!reactMode) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setReactMode(null)
        reactBtnRef.current?.focus()
      }
    }
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (popoverRef.current?.contains(target) || reactBtnRef.current?.contains(target)) return
      setReactMode(null)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [reactMode])

  const longPress = useLongPress((x, y) => {
    if (hasActions) setMenu({ x, y })
  })

  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element
    // Ignore events from portals (menus, dialogs) that bubble through React, and keep the
    // browser menu for links and fields; everything else gets the message menu.
    if (!hasActions || !rootRef.current?.contains(target)) return
    if (target.closest?.('a,input,textarea,audio,video,[contenteditable="true"]')) return
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY })
  }

  // Swipe to reply (touch): a clearly horizontal drag follows the finger, past the threshold it starts a reply.
  const swipeReplyRef = useRef(() => {})
  swipeReplyRef.current = () => {
    if (hasActions && !readOnly) {
      setReactMode(null)
      onReply(msg)
    }
  }
  useEffect(() => {
    const el = rootRef.current
    if (!el || !hasActions || readOnly) return
    const content = el.querySelector<HTMLElement>('.msg-content')
    if (!content) return
    const dir = mine ? -1 : 1
    const THRESHOLD = 60
    let sx = 0
    let sy = 0
    let mode: 'idle' | 'pending' | 'swipe' | 'scroll' = 'idle'
    let armed = false
    const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const reset = (animate: boolean) => {
      el.removeAttribute('data-swiping')
      el.style.removeProperty('--swipe-x')
      el.style.removeProperty('--swipe-p')
      content.style.transition = animate && !reduce() ? 'transform .2s ease-out' : ''
      content.style.transform = ''
      mode = 'idle'
      armed = false
    }
    const onStart = (e: globalThis.TouchEvent) => {
      if (e.touches.length !== 1 || (e.target as Element).closest?.('input,textarea,audio,video,[contenteditable="true"],.reaction-popover,.edit-box,.md-code,.poll-card')) {
        mode = 'scroll'
        return
      }
      sx = e.touches[0].clientX
      sy = e.touches[0].clientY
      mode = 'pending'
      armed = false
      content.style.transition = ''
    }
    const onMove = (e: globalThis.TouchEvent) => {
      if (mode === 'idle' || mode === 'scroll') return
      const dx = (e.touches[0].clientX - sx) * dir
      const rawDx = e.touches[0].clientX - sx
      const dy = e.touches[0].clientY - sy
      if (mode === 'pending') {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(rawDx)) {
          mode = 'scroll'
          return
        }
        if (Math.abs(rawDx) < 14 || Math.abs(rawDx) < Math.abs(dy) * 2) return
        if (dx <= 0) {
          mode = 'scroll'
          return
        }
        mode = 'swipe'
        el.setAttribute('data-swiping', '')
      }
      if (e.cancelable) e.preventDefault()
      const pull = Math.min(dx, THRESHOLD * 1.6)
      // Rubber band past the threshold.
      const shown = pull <= THRESHOLD ? pull : THRESHOLD + (pull - THRESHOLD) * 0.35
      content.style.transform = `translateX(${dir * shown}px)`
      el.style.setProperty('--swipe-p', String(Math.min(1, dx / THRESHOLD)))
      const nowArmed = dx >= THRESHOLD
      if (nowArmed !== armed) {
        armed = nowArmed
        el.toggleAttribute('data-armed', armed)
        if (armed) navigator.vibrate?.(8)
      }
    }
    const onEnd = () => {
      if (mode === 'swipe' && armed) swipeReplyRef.current()
      el.removeAttribute('data-armed')
      reset(true)
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
      reset(false)
    }
  }, [hasActions, mine, msg.id])

  const nameOf = (id: number) => (id === me.id ? 'You' : nameIn(conv, id, 'Someone who left'))

  // Long-press on a reaction chip (touch) opens "Who reacted" instead of toggling the reaction.
  const chipPress = useRef<{ timer?: number; x: number; y: number; fired: boolean }>({ x: 0, y: 0, fired: false })
  const chipTouch = {
    onTouchStart(e: TouchEvent<HTMLButtonElement>) {
      const t = e.touches[0]
      const p = chipPress.current
      window.clearTimeout(p.timer)
      p.fired = false
      p.x = t?.clientX ?? 0
      p.y = t?.clientY ?? 0
      p.timer = window.setTimeout(() => {
        p.fired = true
        p.timer = undefined
        setReactorsOpen(true)
      }, 500)
    },
    onTouchMove(e: TouchEvent<HTMLButtonElement>) {
      const t = e.touches[0]
      const p = chipPress.current
      if (t && Math.hypot(t.clientX - p.x, t.clientY - p.y) > 10) window.clearTimeout(p.timer)
    },
    onTouchEnd(e: TouchEvent<HTMLButtonElement>) {
      const p = chipPress.current
      window.clearTimeout(p.timer)
      if (p.fired) {
        e.preventDefault() // no toggle from the click that follows a long press
        p.fired = false
      }
    },
    onTouchCancel() {
      window.clearTimeout(chipPress.current.timer)
      chipPress.current.fired = false
    },
    onContextMenu(e: MouseEvent<HTMLButtonElement>) {
      // Android's long-press (and a right-click) on a chip: show who reacted, not the message menu.
      e.preventDefault()
      e.stopPropagation()
      setReactorsOpen(true)
    },
  }
  useEffect(() => () => window.clearTimeout(chipPress.current.timer), [])

  const classes = [
    'message',
    mine ? 'mine' : '',
    first ? 'first' : 'cont',
    msg.deleted ? 'deleted' : '',
    (msg.mentions ?? []).includes(me.id) ? 'mentioned' : '',
    pending ? 'pending' : '',
    failed ? 'failed' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={rootRef}
      id={`message-${msg.id}`}
      className={`${classes}${selecting ? ' is-selecting' : ''}${selected ? ' is-selected' : ''}`}
      onClickCapture={selecting ? (e) => { e.preventDefault(); e.stopPropagation(); selection.toggle(msg.id) } : undefined}
      aria-selected={selecting ? selected : undefined}
      data-testid="message-item"
      data-message-id={msg.id}
      data-new={isNew ? '' : undefined}
      data-bump={goneBump || undefined}
      onContextMenu={onContextMenu}
      onPointerEnter={placeToolbar}
      onFocus={placeToolbar}
      {...longPress}
    >
      {hasActions && !readOnly && (
        <span className="swipe-hint" aria-hidden="true">
          <Icon name="reply" size={18} />
        </span>
      )}
      <div className="msg-avatar">
        {first && !mine && (
          <UserLink userId={msg.userId} name={msg.author.displayName} variant="avatar" testid="message-author-avatar">
            <Avatar name={msg.author.displayName} color={msg.author.avatarColor} url={msg.author.avatarUrl} size={32} />
          </UserLink>
        )}
        {!first && !mine && <MessageTimeGutter ts={msg.createdAt} />}
      </div>

      <div className="msg-content">
        {first && (
          <div className="msg-head">
            {(() => {
              const nc = nameColorProps(msg.author)
              return (
                <UserLink userId={msg.userId} name={msg.author.displayName} className={`msg-author${nc.className ? ` ${nc.className}` : ''}`} style={nc.style} testid="message-author">
                  {nameIn(conv, msg.userId, msg.author.displayName)}
                </UserLink>
              )
            })()}
            {/* ---- v4:CLIENT-ADMIN ---- */}
            <VerifiedTick verified={msg.author.verified} />
            <RoleBadge role={msg.author.role} />
            {/* ---- end v4:CLIENT-ADMIN ---- */}
            <CustomRoleBadges roles={msg.author.customRoles} max={2} />
            <MessageTime ts={msg.createdAt} />
            {pending && <PendingClock />}
            {mine && !pending && <ReceiptTicks msg={msg} conv={conv} me={me} />}
          </div>
        )}
        {!first && mine && <MessageTimeGutter ts={msg.createdAt} mine />}

        <MessageTags msg={msg} />

        {editing ? (
          <div className="edit-box">
            <textarea
              className="input edit-input"
              data-testid="edit-input"
              aria-label="Edit message"
              value={editText}
              autoFocus
              rows={2}
              onChange={(e) => setEditText(e.target.value)}
              onKeyDown={onEditKey}
            />
            <div className="edit-actions">
              <button type="button" className="btn small" data-testid="message-edit-cancel" onClick={cancelEdit}>
                Cancel
              </button>
              <button
                type="button"
                className="btn small primary"
                data-testid="message-edit-save"
                disabled={!editText.trim()}
                onClick={() => void saveEdit()}
              >
                Save
              </button>
            </div>
            <div className="edit-hint">Enter to save · Shift+Enter for a new line · Esc to cancel</div>
          </div>
        ) : (
          <div
            className={`bubble${msg.attachment?.type.startsWith('image/') && !msg.body && !msg.replyTo && !msg.poll && !msg.deleted && !hiddenForMe ? ' bubble-media' : ''}${msg.replyTo ? ' has-quote' : ''}${msg.command && !msg.deleted && !hiddenForMe ? ` fx-card fx-${msg.command}` : ''}`}
            data-command={msg.command && !msg.deleted && !hiddenForMe ? msg.command : undefined}
          >
            {msg.replyTo && (
              <button
                type="button"
                className="reply-quote"
                data-testid="reply-quote"
                aria-label={`Jump to the message from ${nameIn(conv, msg.replyTo.author.id, msg.replyTo.author.displayName)}`}
                onClick={() => {
                  const id = msg.replyTo!.id
                  actions.jumpTo(conv.id, id).catch(() => toast.error('That message is no longer available'))
                }}
              >
                <span className="rq-author">{nameIn(conv, msg.replyTo.author.id, msg.replyTo.author.displayName)}</span>
                <span className="rq-text">{quoteText(quoted ? { ...msg.replyTo, body: quoted.body, deleted: quoted.deleted, hasAttachment: !!quoted.attachment } : msg.replyTo)}</span>
              </button>
            )}
            {msg.deleted ? (
              <div className="msg-body" data-testid="message-body">
                <em>Message deleted</em>
                <DeletedContent messageId={msg.id} me={me} />{/* ---- deleted retention ---- staff with view_deleted_messages */}
              </div>
            ) : hiddenForMe ? (
              <div className="msg-body moderated-notice" data-testid="moderated-notice">
                <em>Message hidden by moderation</em>
              </div>
            ) : (
              <>
                {msg.moderation?.hidden && (
                  <span className="hidden-tag" data-testid="hidden-tag">
                    {isAdmin ? 'Hidden' : 'Hidden from others by moderation'}
                  </span>
                )}
                {msg.body && !msg.poll && (
                  <div className="msg-body" data-testid="message-body">
                    {msg.command === 'shrug' ? msg.body : renderMarkdown(msg.body, me.username, conv.id)}
                  </div>
                )}
              </>
            )}
            {msg.poll && !msg.deleted && (readOnly ? (
              <div inert className="poll-readonly"><PollCard msg={msg} poll={msg.poll} conv={conv} me={me} /></div>
            ) : <PollCard msg={msg} poll={msg.poll} conv={conv} me={me} />)}
            {msg.attachment && !msg.deleted && (
              <AttachmentView attachment={msg.attachment} onOpenImage={() => setLightboxOpen(true)} />
            )}
            {msg.editedAt && !msg.deleted && (
              <EditedButton msg={msg} me={me} />
            )}
          </div>
        )}

        {!readOnly && <SuggestionVotes msg={msg} conv={conv} me={me} />}{/* ---- algo ---- Suggestion box only */}

        {!msg.deleted && msg.reactions.length > 0 && (
          <div className="reactions">
            {msg.reactions.map((r) => {
              const reacted = r.userIds.includes(me.id)
              const who = reactorNames(r.userIds, nameOf)
              return (
                <Tooltip key={r.emoji} label={`${who} reacted with ${r.emoji}`}>
                  <button
                    type="button"
                    data-testid="reaction-chip"
                    className={`reaction-chip${reacted ? ' mine' : ''}`}
                    aria-label={readOnly ? `${r.emoji} ${r.count}. ${who}.` : `${r.emoji} ${r.count}. ${who}. ${reacted ? 'Remove your reaction' : 'Add your reaction'}`}
                    aria-pressed={reacted}
                    aria-disabled={readOnly || undefined}
                    disabled={pending || failed}
                    onClick={() => toggleReaction(r.emoji)}
                    {...chipTouch}
                  >
                    <Bump value={reacted} aria-hidden="true">
                      <EmojiGlyph emoji={r.emoji} />
                    </Bump>
                    <Bump value={r.count} className="reaction-count" aria-hidden="true">
                      {r.count}
                    </Bump>
                  </button>
                </Tooltip>
              )
            })}
          </div>
        )}

        {(() => {
          const showReplies = !msg.deleted && !pending && !failed && (msg.replyCount ?? 0) > 0 && !readOnly
          const showTick = mine && !first && !pending
          if (!showReplies && !showTick) return null
          return (
            <div className="msg-foot">
              {showReplies && <RepliesLink conversationId={conv.id} msg={msg} />}
              {showTick && <ReceiptTicks msg={msg} conv={conv} me={me} />}
            </div>
          )
        })()}

        {failed && (
          <div className="msg-failed" role="alert" data-testid="message-failed">
            <span className="msg-failed-text">Not sent. Check your connection.</span>
            <button
              type="button"
              className="btn small"
              data-testid="message-retry"
              onClick={() => msg.clientId && void composerActions.retrySend?.(msg.clientId)}
            >
              Retry
            </button>
            <button
              type="button"
              className="btn small danger"
              data-testid="message-discard"
              onClick={() => msg.clientId && void composerActions.discardFailed?.(msg.clientId)}
            >
              Delete
            </button>
          </div>
        )}

        {error && <div className="msg-error">{error}</div>}
      </div>

      {hasActions && readOnly && (
        <div className="msg-actions" role="toolbar" aria-label="Message actions" data-testid="message-actions">
          <button
            ref={moreRef}
            type="button"
            className="icon-btn"
            aria-label="More actions"
            title="More actions"
            aria-haspopup="menu"
            data-testid="message-more"
            onClick={() => moreRef.current && setMenu(moreRef.current)}
          >
            <FIcon name="more" size={16} />
          </button>
        </div>
      )}
      {hasActions && !readOnly && (
        <div className="msg-actions" role="toolbar" aria-label="Message actions" data-testid="message-actions">
          <button
            ref={reactBtnRef}
            type="button"
            className="icon-btn"
            aria-label="React"
            title="React"
            data-testid="message-react"
            aria-expanded={reactMode !== null}
            onClick={() => setReactMode((m) => (m ? null : 'quick'))}
          >
            <Icon name="smile" size={16} />
          </button>
          <IconButton
            label="Reply"
            testid="message-reply"
            onClick={() => {
              setReactMode(null)
              onReply(msg)
            }}
          >
            <Icon name="reply" size={16} />
          </IconButton>
          {canPin && (
            <IconButton label={msg.pinned ? 'Unpin' : 'Pin'} testid="message-pin" onClick={() => void togglePin()}>
              <FIcon name="pin" size={16} />
            </IconButton>
          )}
          <IconButton label="Forward" testid="message-forward" onClick={() => setForwardOpen(true)}>
            <FIcon name="forward" size={16} />
          </IconButton>
          {!mine && (
            <span className="msg-report-wrap" ref={reportWrapRef}>
              <ReportMessageButton conversationId={conv.id} messageId={msg.id} />
            </span>
          )}
          {canChange && (
            <IconButton label="Edit" testid="message-edit" onClick={startEdit}>
              <Icon name="edit" size={16} />
            </IconButton>
          )}
          {canChange && (
            <IconButton label="Delete" testid="message-delete" onClick={() => runAction('delete')}>
              <Icon name="trash" size={16} />
            </IconButton>
          )}
          <button
            ref={moreRef}
            type="button"
            className="icon-btn"
            aria-label="More actions"
            title="More actions"
            aria-haspopup="menu"
            data-testid="message-more"
            onClick={() => moreRef.current && setMenu(moreRef.current)}
          >
            <FIcon name="more" size={16} />
          </button>
        </div>
      )}

      {reactMode && !readOnly && (
        <div ref={popoverRef} className="reaction-popover" data-testid="reaction-popover">
          {reactMode === 'quick' ? (
            <div
              className="reaction-picker"
              role="group"
              aria-label="Pick a reaction"
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                const btns = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button'))
                const i = btns.indexOf(document.activeElement as HTMLElement)
                e.preventDefault()
                btns[(i + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length]?.focus()
              }}
            >
              {quickReactions().map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  data-testid="reaction-option"
                  aria-label={`React with ${emoji}`}
                  onClick={() => {
                    recordEmojiUse(emoji)
                    toggleReaction(emoji)
                  }}
                >
                  {emoji}
                </button>
              ))}
              <button
                type="button"
                className="reaction-more"
                data-testid="reaction-more"
                aria-label="More reactions"
                title="More reactions"
                onClick={() => setReactMode('full')}
              >
                +
              </button>
            </div>
          ) : (
            <EmojiPicker onPick={toggleReaction} onClose={() => setReactMode(null)} />
          )}
        </div>
      )}

      {menu && hasActions && (
        <MessageMenu
          anchor={menu}
          msg={msg}
          conv={conv}
          me={me}
          onAction={runAction}
          onClose={() => setMenu(null)}
          readOnly={readOnly}
        />
      )}
      {forwardOpen && !readOnly && <ForwardDialog messageId={msg.id} onClose={() => setForwardOpen(false)} />}
      {reactorsOpen && <ReactorsDialog msg={msg} conv={conv} me={me} onClose={() => setReactorsOpen(false)} />}
      {lightboxOpen && msg.attachment && (
        <Lightbox conversationId={conv.id} messageId={msg.id} onClose={() => setLightboxOpen(false)} />
      )}
    </div>
  )
}

/** One-line preview of a quoted message: text, else what kind of attachment, else that it is gone. */
function quoteText(r: NonNullable<Message['replyTo']>): string {
  if (r.deleted) return 'Message deleted'
  if (r.body) return r.body
  if (r.hasAttachment) return 'Attachment'
  return 'Message unavailable'
}

/** Full date and time for tooltips, e.g. "Tue, Nov 24, 2026, 9:41 AM". */
function fullTime(ts: number): string {
  return new Date(ts).toLocaleString([], {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function MessageTime({ ts }: { ts: number }) {
  return (
    <Tooltip label={fullTime(ts)}>
      <time className="msg-time" dateTime={new Date(ts).toISOString()}>
        {formatTime(ts)}
      </time>
    </Tooltip>
  )
}

/** Continuation rows have no header, so their time shows only on hover (gutter, or beside the bubble for own messages). */
function MessageTimeGutter({ ts, mine = false }: { ts: number; mine?: boolean }) {
  return (
    <Tooltip label={fullTime(ts)}>
      <time className={`msg-time-gutter${mine ? ' mine' : ''}`} dateTime={new Date(ts).toISOString()}>
        {new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
      </time>
    </Tooltip>
  )
}

function PendingClock() {
  return (
    <span className="msg-pending" data-testid="message-pending" title="Sending" aria-label="Sending">
      <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M12 7v5l3 2" />
      </svg>
    </span>
  )
}

function AttachmentView({ attachment, onOpenImage }: { attachment: Attachment; onOpenImage: () => void }) {
  if (attachment.type.startsWith('audio/')) {
    return <AudioPlayer src={attachment.url} name={attachment.name} />
  }
  if (attachment.type.startsWith('image/')) {
    return (
      <button type="button" className="attach-image" data-testid="attach-image" aria-label={`Open image ${attachment.name}`} onClick={onOpenImage}>
        {(() => {
          // GIFs carry their size in the name ("GIF 480x270"), so the bubble keeps its shape while it loads.
          const m = /^GIF (\d{1,4})x(\d{1,4})$/.exec(attachment.name)
          return m
            ? <img src={gifSrc(attachment.url)} onError={(e) => { retryGif(e.currentTarget, attachment.url) }} alt="GIF" loading="lazy" decoding="async" referrerPolicy="no-referrer" width={+m[1]} height={+m[2]} className="attach-gif" style={{ aspectRatio: `${m[1]} / ${m[2]}` }} />
            : <img src={attachment.url} alt={attachment.name} loading="lazy" decoding="async" />
        })()}
      </button>
    )
  }
  return (
    <a className="attach-file" href={attachment.url} target="_blank" rel="noopener noreferrer" download={attachment.name}>
      <Icon name="paperclip" size={14} />
      <span>{attachment.name}</span>
    </a>
  )
}

