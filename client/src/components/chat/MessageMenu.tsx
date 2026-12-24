import { actions } from '../../actions'
import { quickReactions, recordEmojiUse } from '../../lib/frecency' // ---- algo ---- quick row ranked by frecency
import { useEffect, useRef, type TouchEvent } from 'react'
import { api, errorMessage } from '../../api'
import { store } from '../../store'
import { Menu, confirmDialog, toast, type MenuItem as UiMenuItem } from '../../ui'
import { canModerate } from '../admin/access'
import { FIcon } from '../featureIcons'
import type { Conversation, Me, Message } from '../../types'

/** Actions a message menu (right-click, "more" button, long-press) can trigger. */
export type MessageAction =
  | 'reply'
  | 'react'
  | 'copy'
  | 'quote'
  | 'link'
  | 'star'
  | 'bookmark'
  | 'pin'
  | 'forward'
  | 'replies'
  | 'reactions'
  | 'edit'
  | 'hide'
  | 'delete'
  | 'select'
  | 'purge'
  | 'report'

export type MenuItem = UiMenuItem
export type MenuAnchor = HTMLElement | { x: number; y: number }

/**
 * Items for one message, in groups: respond, keep/share, thread, own-message edits, staff, then the
 * destructive item last. Pending (not yet saved) and deleted messages get no actions.
 */
export function messageMenuItems(
  msg: Message,
  conv: Conversation,
  me: Me,
  run: (action: MessageAction) => void,
  readOnly = false,
): MenuItem[] {
  if (msg.pending) return []
  // Deleted: staff who can delete get one more step, removing the "Message deleted" placeholder for good.
  if (msg.deleted) {
    return msg.id > 0 && canModerate(me, msg.author, 'delete_messages')
      ? [{ label: 'Delete permanently', icon: 'trash', testid: 'msg-action-purge', danger: true, onSelect: () => run('purge') }]
      : []
  }
  const mine = msg.userId === me.id
  const canPin = conv.type === 'dm' || conv.myRole === 'owner' || conv.myRole === 'admin'
  const hasBody = msg.body.trim().length > 0
  const staffHide = !mine && canModerate(me, msg.author, 'hide_messages')
  const item = (label: string, action: MessageAction, icon: MenuItem['icon'], extra: Partial<MenuItem> = {}): MenuItem => ({
    label,
    icon,
    testid: `msg-action-${action}`,
    onSelect: () => run(action),
    ...extra,
  })
  const sep: MenuItem = { separator: true }
  const replies = msg.replyCount ?? 0

  // ---- spectate ---- read-only: copy, who reacted, and the moderation actions the viewer holds (admin endpoints)
  if (readOnly) {
    return [
      item('Copy text', 'copy', 'copy', { hidden: !hasBody }),
      item('Who reacted', 'reactions', 'smile', { hidden: msg.reactions.length === 0 }),
      sep,
      item(msg.moderation?.hidden ? 'Unhide (staff)' : 'Hide (staff)', 'hide', 'eye', { hidden: !canModerate(me, msg.author, 'hide_messages') }),
      item('Delete (staff)', 'delete', 'trash', { danger: true, hidden: !canModerate(me, msg.author, 'delete_messages') }),
      item('Select…', 'select', 'check', { hidden: !canModerate(me, msg.author, 'delete_messages') }),
    ]
  }

  return [
    item('Reply', 'reply', 'reply'),
    item('React', 'react', 'smile'),
    sep,
    item('Copy text', 'copy', 'copy', { hidden: !hasBody }),
    item('Quote', 'quote', 'quote', { hidden: !hasBody }),
    item('Copy link', 'link', 'link'),
    item('Forward', 'forward', <FIcon name="forward" size={16} />),
    sep,
    item(msg.starred ? 'Unstar' : 'Star', 'star', msg.starred ? 'star-filled' : 'star'),
    item(msg.bookmarked ? 'Remove from Saved' : 'Save', 'bookmark', msg.bookmarked ? 'bookmark-filled' : 'bookmark'),
    item(msg.pinned ? 'Unpin' : 'Pin', 'pin', <FIcon name="pin" size={16} />, { hidden: !canPin }),
    item(`View ${replies} ${replies === 1 ? 'Reply' : 'Replies'}`, 'replies', 'thread', { hidden: replies === 0 }),
    item('Who reacted', 'reactions', 'smile', { hidden: msg.reactions.length === 0 }),
    sep,
    item('Edit', 'edit', 'edit', { hidden: !mine }),
    item(msg.moderation?.hidden ? 'Unhide (staff)' : 'Hide (staff)', 'hide', 'eye', { hidden: !staffHide }),
    item('Select…', 'select', 'check'),
    item(mine ? 'Delete' : 'Delete (staff)', 'delete', 'trash', { danger: true, hidden: !mine && !canModerate(me, msg.author, 'delete_messages') }),
    item('Report', 'report', 'flag', { danger: true, hidden: mine }),
  ]
}

interface MessageMenuProps {
  anchor: MenuAnchor
  msg: Message
  conv: Conversation
  me: Me
  onAction: (action: MessageAction) => void
  onClose: () => void
  readOnly?: boolean
}


export function MessageMenu({ anchor, msg, conv, me, onAction, onClose, readOnly = false }: MessageMenuProps) {
  const items = messageMenuItems(msg, conv, me, (action) => {
    onClose()
    onAction(action)
  }, readOnly)
  const quick = !msg.deleted && msg.kind !== 'system' && !readOnly ? (
    <div className="ui-menu-quick" role="group" aria-label="Quick reactions">
      {quickReactions().map((e) => (
        <button
          key={e}
          type="button"
          className="ui-menu-quick-btn"
          aria-label={`React ${e}`}
          data-testid="quick-react"
          onClick={() => {
            onClose()
            recordEmojiUse(e)
            void actions.toggleReaction(msg.conversationId, msg.id, e).catch(() => {})
          }}
        >
          {e}
        </button>
      ))}
    </div>
  ) : null
  return <Menu items={items} anchor={anchor} onClose={onClose} label="Message actions" header={quick} />
}

/** Quote text for the composer: each line prefixed with "> ". */
export function quoteText(body: string): string {
  return body
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

/** Composer listens for this and inserts the quoted text. detail.text is already "> " prefixed. */
export function dispatchQuote(conversationId: number, body: string): void {
  window.dispatchEvent(
    new CustomEvent('sillychat:quote', { detail: { conversationId, text: quoteText(body) } }),
  )
}

/** PANELS listens for this to open the thread (replies) view. */
export function dispatchOpenThread(conversationId: number, messageId: number): void {
  window.dispatchEvent(new CustomEvent('sillychat:open-thread', { detail: { conversationId, messageId } }))
}

export async function copyText(text: string, okMessage = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(okMessage)
  } catch {
    toast.error('Could not copy to the clipboard')
  }
}

export function messageLink(messageId: number): string {
  return `${window.location.href.split('#')[0]}#message-${messageId}`
}

export async function toggleStar(msg: Message): Promise<void> {
  const starred = !msg.starred
  try {
    await api.star(msg.id, starred)
  } catch (err) {
    toast.error(errorMessage(err))
    return
  }
  const latest = store.getState().messages[msg.conversationId]?.items.find((m) => m.id === msg.id) ?? msg
  store.dispatch({ type: 'messageUpdated', message: { ...latest, starred } })
  toast.success(starred ? 'Starred' : 'Removed from starred')
}

/** Saves or unsaves (bookmarks) a message. Private: only the caller's copy changes. */
export async function toggleBookmark(msg: Message): Promise<void> {
  const on = !msg.bookmarked
  try {
    await api.bookmark(msg.id, on)
  } catch (err) {
    toast.error(errorMessage(err))
    return
  }
  const latest = store.getState().messages[msg.conversationId]?.items.find((m) => m.id === msg.id) ?? msg
  store.dispatch({ type: 'messageUpdated', message: { ...latest, bookmarked: on } })
  toast.success(on ? 'Saved' : 'Removed from Saved')
}

/** Delete needs an explicit confirm: the server has no undelete. Resolves true when deleted. */
export async function confirmDelete(): Promise<boolean> {
  return confirmDialog({
    title: 'Delete this message?',
    body: 'It will be removed for everyone in this conversation. This cannot be undone.',
    confirmLabel: 'Delete',
    danger: true,
  })
}

/** Permanent delete confirm. */
export async function confirmPurge(): Promise<boolean> {
  return confirmDialog({
    title: 'Delete permanently?',
    body: 'Removes the "Message deleted" placeholder and the copy kept for staff. This cannot be undone.',
    confirmLabel: 'Delete permanently',
    danger: true,
  })
}

const INTERACTIVE = 'a,button,input,textarea,select,audio,video,[contenteditable="true"]'
const MOVE_TOLERANCE_PX = 10

/**
 * Long-press (450 ms) for touch: opens the message menu at the touch point. Moving more than a few
 * pixels (scrolling) cancels it; a press that fired swallows the follow-up click. `onControls`: also when the press lands
 * on a button (chat rows, which are one big button).
 */
export function useLongPress(onLongPress: (x: number, y: number) => void, delayMs = 500, onControls = false) {
  const timer = useRef<number | undefined>(undefined)
  const origin = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const callback = useRef(onLongPress)
  callback.current = onLongPress

  const cancel = () => {
    window.clearTimeout(timer.current)
    timer.current = undefined
    origin.current = null
  }
  useEffect(() => cancel, [])

  return {
    onTouchStart(e: TouchEvent<HTMLElement>) {
      const target = e.target as Element
      // The image/GIF thumbnail is a button (it opens the lightbox on tap) but should still long-press into the menu.
      const hit = target.closest?.(INTERACTIVE)
      if (e.touches.length !== 1 || (hit && !onControls && !hit.classList.contains('attach-image'))) return
      const touch = e.touches[0]
      fired.current = false
      origin.current = { x: touch.clientX, y: touch.clientY }
      const { x, y } = origin.current
      timer.current = window.setTimeout(() => {
        fired.current = true
        origin.current = null
        callback.current(x, y)
      }, delayMs)
    },
    onTouchMove(e: TouchEvent<HTMLElement>) {
      const start = origin.current
      if (!start || e.touches.length !== 1) return
      const touch = e.touches[0]
      if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > MOVE_TOLERANCE_PX) cancel()
    },
    onTouchEnd(e: TouchEvent<HTMLElement>) {
      cancel()
      if (fired.current) {
        // Stop the synthesized click that would follow a long press.
        e.preventDefault()
        fired.current = false
      }
    },
    onTouchCancel() {
      cancel()
      fired.current = false
    },
  }
}
