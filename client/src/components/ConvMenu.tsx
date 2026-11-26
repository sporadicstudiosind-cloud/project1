import { useLayoutEffect, useRef, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { NOTIFY_LABEL, notifyLevel, otherMember } from '../conv'
import { useAppState } from '../hooks'
import { blockUser, setConversationPrefs, unblockUser } from '../featureActions'
import { store } from '../store'
import type { Conversation, NotifyLevel } from '../types'
import { confirmDialog, Menu, toast, type MenuItem } from '../ui'
import { openPanel } from './panel/panelState'
import { markConversationRead, setNotifyLevel } from './sidebar/sidebarActions'
import { FIcon } from './featureIcons'
import { IconButton } from './Icon'

/** The "..." button beside each row. A sibling of the row button, never nested inside it. */
export function ConvMenuButton({ open, onOpen }: { open: boolean; onOpen: (el: HTMLElement) => void }) {
  return (
    <IconButton
      label="Conversation options"
      testid="conv-menu"
      className="conv-menu-btn"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(e) => {
        e.stopPropagation()
        onOpen(e.currentTarget)
      }}
    >
      <FIcon name="more" size={16} />
    </IconButton>
  )
}

export type MenuAnchor = HTMLElement | { x: number; y: number }

const LEVELS: NotifyLevel[] = ['all', 'mentions', 'none']

function fail(err: unknown) {
  toast.error(errorMessage(err))
}

/** Opens the info panel and brings its Chat theme section into view. */
export function openChatTheme(): void {
  openPanel('info')
  let tries = 0
  const reveal = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="chat-theme-picker"]')
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    } else if (tries++ < 10) {
      window.setTimeout(reveal, 60)
    }
  }
  window.setTimeout(reveal, 60)
}

/** Confirms (when blocking) and toggles the block on the other person in a DM. */
export async function toggleBlockUser(other: { id: number; displayName: string }, blocked: boolean): Promise<void> {
  if (!blocked) {
    const ok = await confirmDialog({
      title: `Block ${other.displayName}?`,
      body: 'They will not be able to message you.',
      confirmLabel: 'Block',
      danger: true,
    })
    if (!ok) return
  }
  try {
    if (blocked) await unblockUser(other.id)
    else await blockUser(other.id)
  } catch (err) {
    fail(err)
  }
}

/**
 * Conversation menu: pin, mark as read, notifications, archive, chat theme, block (DMs), leave (groups).
 * Used by the sidebar row ("..." button, right click, context-menu key) and the chat header. Items that
 * do not apply are left out: the suggestion box has no pin, archive, block or leave. Notification
 * choices replace the main items in the same sheet (Back returns), so the flow stays in one menu.
 */
export function ConvMenu({
  conv,
  meId,
  anchor,
  onClose,
  variant = 'row',
}: {
  conv: Conversation
  meId: number
  anchor: MenuAnchor
  onClose: () => void
  /** "header" adds the chat details shortcut; the theme shortcut only makes sense for the open chat. */
  variant?: 'row' | 'header'
}) {
  const [view, setView] = useState<'main' | 'notify'>('main')
  const state = useAppState()
  // The UI kit's Menu calls onClose right after every onSelect. Switching view must not close the menu,
  // so the next close request from that same click is swallowed.
  const swallowClose = useRef(false)
  const level = notifyLevel(conv)
  const isGroup = conv.type === 'group' && !conv.isGlobal
  const general = conv.globalKind === 'general'
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  const blocked = other ? state.blockedIds.includes(other.id) : false
  const staff = state.me?.role === 'owner' || state.me?.role === 'admin'
  const canTheme = variant === 'header' && (!conv.isGlobal || staff)

  const switchView = (next: 'main' | 'notify') => {
    swallowClose.current = true
    setView(next)
  }
  const requestClose = () => {
    if (swallowClose.current) {
      swallowClose.current = false
      return
    }
    onClose()
  }

  const mainItems: MenuItem[] = [
    {
      label: conv.pinned ? 'Unpin' : 'Pin to top',
      icon: <FIcon name="pin" size={16} />,
      testid: 'conv-pin',
      hidden: !!conv.isGlobal,
      onSelect: () => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail),
    },
    {
      label: 'Mark as read',
      icon: 'check',
      testid: 'conv-mark-read',
      disabled: conv.unreadCount === 0 || !conv.lastMessage,
      onSelect: () => void markConversationRead(conv).catch(fail),
    },
    {
      label: 'Notifications',
      icon: level === 'all' ? 'bell' : 'bellOff',
      shortcut: NOTIFY_LABEL[level],
      testid: 'notify-open',
      onSelect: () => switchView('notify'),
    },
    {
      label: general ? (conv.archived ? 'Show #general' : 'Hide #general') : conv.archived ? 'Unarchive' : 'Archive',
      icon: <FIcon name="archive" size={16} />,
      testid: general ? 'conv-hide-general' : 'conv-archive',
      hidden: !!conv.isGlobal && !general,
      onSelect: () => void setConversationPrefs(conv.id, { archived: !conv.archived }).catch(fail),
    },
    { separator: true },
    { label: 'Chat theme', icon: 'sparkles', testid: 'conv-theme', hidden: !canTheme, onSelect: openChatTheme },
    {
      label: 'Chat details',
      icon: 'info',
      testid: 'conv-details',
      hidden: variant !== 'header',
      onSelect: () => openPanel('info'),
    },
    { separator: true },
    {
      label: blocked ? 'Unblock' : 'Block user',
      icon: <FIcon name="block" size={16} />,
      danger: true,
      testid: 'block-user',
      hidden: !other,
      onSelect: () => other && void toggleBlockUser(other, blocked),
    },
    {
      label: 'Leave group',
      icon: 'logout',
      danger: true,
      testid: 'conv-leave',
      hidden: !isGroup,
      onSelect: () => void leaveGroup(conv, meId).catch(fail),
    },
  ]

  const notifyItems: MenuItem[] = [
    ...LEVELS.map(
      (lvl): MenuItem => ({
        label: NOTIFY_LABEL[lvl],
        icon: lvl === 'none' ? 'bellOff' : lvl === 'mentions' ? 'at' : 'bell',
        checked: lvl === level,
        testid: `notify-${lvl}`,
        onSelect: () => {
          if (lvl !== level) void setNotifyLevel(conv, lvl).catch(fail)
        },
      }),
    ),
    { separator: true },
    { label: 'Back', icon: 'back', onSelect: () => switchView('main') },
  ]

  // The Menu element is re-used between views; give it a stable test id and re-focus after the swap.
  const firstRender = useRef(true)
  useLayoutEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      if (view === 'main') return
    }
    const root = document.querySelector<HTMLElement>(
      view === 'notify' ? '[role="menu"][aria-label="Notifications"]' : '[role="menu"][aria-label="Conversation options"]',
    )
    if (!root) return
    if (view === 'notify') root.dataset.testid = 'notify-menu'
    // Items were replaced by the view switch: put focus back on the first item.
    if (!root.contains(document.activeElement)) root.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus()
  })

  return (
    <Menu
      items={view === 'main' ? mainItems : notifyItems}
      anchor={anchor}
      onClose={requestClose}
      label={view === 'main' ? 'Conversation options' : 'Notifications'}
    />
  )
}

async function leaveGroup(conv: Conversation, meId: number): Promise<void> {
  const ok = await confirmDialog({
    title: 'Leave this group?',
    body: 'You will stop receiving its messages until someone adds you back.',
    confirmLabel: 'Leave group',
    danger: true,
  })
  if (!ok) return
  await api.removeMember(conv.id, meId)
  const wasActive = store.getState().activeId === conv.id
  actions.removeConversation(conv.id)
  if (wasActive) await actions.openConversation(null)
}
