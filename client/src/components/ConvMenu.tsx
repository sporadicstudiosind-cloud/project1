import { useLayoutEffect, useRef, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { NOTIFY_LABEL, notifyLevel } from '../conv'
import { setConversationPrefs } from '../featureActions'
import { store } from '../store'
import type { Conversation, NotifyLevel } from '../types'
import { confirmDialog, Menu, toast, type MenuItem } from '../ui'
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

/**
 * Row menu: pin, mark as read, notifications, archive, leave. Opened by the row's "..." button,
 * the context-menu key or Shift+F10, or a right click. Notification choices replace the main items
 * in the same popover (Back returns), so the flow stays in one menu.
 */
export function ConvMenu({
  conv,
  meId,
  anchor,
  onClose,
}: {
  conv: Conversation
  meId: number
  anchor: MenuAnchor
  onClose: () => void
}) {
  const [view, setView] = useState<'main' | 'notify'>('main')
  // The UI kit's Menu calls onClose right after every onSelect. Switching view must not close the menu,
  // so the next close request from that same click is swallowed.
  const swallowClose = useRef(false)
  const level = notifyLevel(conv)
  const isGroup = conv.type === 'group'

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
      icon: 'pin',
      onSelect: () => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail),
    },
    {
      label: 'Mark as read',
      disabled: conv.unreadCount === 0 || !conv.lastMessage,
      onSelect: () => void markConversationRead(conv).catch(fail),
    },
    {
      label: 'Notifications',
      icon: level === 'all' ? 'bell' : 'bellOff',
      shortcut: NOTIFY_LABEL[level],
      onSelect: () => switchView('notify'),
    },
    {
      label: conv.archived ? 'Unarchive' : 'Archive',
      icon: 'archive',
      onSelect: () => void setConversationPrefs(conv.id, { archived: !conv.archived }).catch(fail),
    },
  ]
  if (isGroup) {
    mainItems.push(
      { separator: true },
      {
        label: 'Leave group',
        icon: 'logout',
        danger: true,
        onSelect: () => void leaveGroup(conv, meId).catch(fail),
      },
    )
  }

  const notifyItems: MenuItem[] = [
    ...LEVELS.map(
      (lvl): MenuItem => ({
        label: `${lvl === level ? '✓ ' : ''}${NOTIFY_LABEL[lvl]}`,
        icon: lvl === 'none' ? 'bellOff' : 'bell',
        onSelect: () => {
          if (lvl !== level) void setNotifyLevel(conv, lvl).catch(fail)
        },
      }),
    ),
    { separator: true },
    { label: 'Back', icon: 'chevron-down', onSelect: () => switchView('main') },
  ]

  // The UI kit renders the menu in a portal with no test hooks on items, so tag them here.
  const testids: Record<string, string> = {
    'Pin to top': 'conv-pin',
    Unpin: 'conv-pin',
    Archive: 'conv-archive',
    Unarchive: 'conv-archive',
    Notifications: 'notify-open',
    'Mark as read': 'conv-mark-read',
    'Leave group': 'conv-leave',
  }
  useLayoutEffect(() => {
    const root = document.querySelector<HTMLElement>(
      view === 'notify' ? '[role="menu"][aria-label="Notifications"]' : '[role="menu"][aria-label="Conversation options"]',
    )
    if (!root) return
    if (view === 'notify') root.dataset.testid = 'notify-menu'
    root.querySelectorAll<HTMLElement>('[role="menuitem"]').forEach((el) => {
      const id = testids[el.dataset.label ?? '']
      if (id) el.dataset.testid = id
    })
    // Items were replaced by the view switch: put focus back on the first item.
    if (!root.contains(document.activeElement)) root.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus()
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
