import { useState } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { NOTIFY_LABEL, notifyLevel, otherMember } from '../../conv'
import { setConversationPrefs } from '../../featureActions'
import { store } from '../../store'
import type { Conversation, NotifyLevel } from '../../types'
import { confirmDialog, promptDialog, toast } from '../../ui'
import { openChatTheme, toggleBlockUser } from '../../components/ConvMenu'
import { markConversationRead, markUnread, setNotifyLevel } from '../../components/sidebar/sidebarActions'
import { Icon } from '../../ds'
import { ArchiveGlyph, InfoGlyph, BellOffGlyph, UnreadGlyph } from './icons'
import { FloatMenu, type Anchor, type MenuItemDef } from './FloatMenu'

const LEVELS: NotifyLevel[] = ['all', 'mentions', 'none']
const fail = (err: unknown) => toast.error(errorMessage(err))

export async function leaveGroup(conv: Conversation, meId: number): Promise<void> {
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

export { openChatTheme }

/** Jump to date: pick a day, open the chat at the first message sent that day (or after it). */
export async function jumpToDate(conv: Conversation): Promise<void> {
  const today = new Date()
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const v = await promptDialog({ title: 'Jump to date', label: 'Show messages from', inputType: 'date', max: iso(today), initial: iso(today), confirmLabel: 'Go', testid: 'jump-date-input' })
  if (!v) return
  const [y, m, d] = v.split('-').map(Number)
  if (!y || !m || !d) return
  try {
    const r = await api.messageAt(conv.id, new Date(y, m - 1, d).getTime()) // local midnight of that day
    if (r.id == null) { toast.info('Nothing in this chat yet.'); return }
    await actions.jumpTo(conv.id, r.id)
  } catch (e) { toast.error(errorMessage(e)) }
}

interface Ctx {
  conv: Conversation
  meId: number
  blocked: boolean
  staff: boolean
  /** header = the open chat's menu (adds details and theme). */
  variant: 'row' | 'header'
  onDetails?: () => void
  onGroupSettings?: () => void
}

/** The 1.4 conversation menu: pin, mark read, notifications, archive, theme, details, block, leave. */
export function mainItems(c: Ctx, goNotify: () => void): MenuItemDef[] {
  const { conv, meId } = c
  const level = notifyLevel(conv)
  const isGroup = conv.type === 'group' && !conv.isGlobal
  const general = conv.globalKind === 'general'
  const other = conv.type === 'dm' ? otherMember(conv, meId) : undefined
  const canTheme = c.variant === 'header' && (!conv.isGlobal || c.staff)
  return [
    { id: 'pin', label: conv.pinned ? 'Unpin' : 'Pin to top', icon: <Icon name="pin" size={16} />, testid: 'conv-pin', hidden: !!conv.isGlobal, onSelect: () => void setConversationPrefs(conv.id, { pinned: !conv.pinned }).catch(fail) },
    { id: 'read', label: 'Mark as read', icon: <Icon name="check" size={16} />, testid: 'conv-mark-read', hidden: conv.unreadCount === 0 || !conv.lastMessage, onSelect: () => void markConversationRead(conv).catch(fail) },
    { id: 'unread', label: 'Mark as unread', icon: <UnreadGlyph size={16} />, testid: 'conv-mark-unread', hidden: conv.unreadCount > 0 || !conv.lastMessage, onSelect: () => void markUnread(conv).catch(fail) },
    { id: 'notify', label: 'Notifications', icon: level === 'all' ? <Icon name="bell" size={16} /> : <BellOffGlyph size={16} />, hint: NOTIFY_LABEL[level], testid: 'notify-open', keepOpen: true, onSelect: goNotify },
    { id: 'archive', label: general ? (conv.archived ? 'Show #general' : 'Hide #general') : conv.archived ? 'Unarchive' : 'Archive', icon: <ArchiveGlyph size={16} />, testid: general ? 'conv-hide-general' : 'conv-archive', hidden: !!conv.isGlobal && !general, onSelect: () => void setConversationPrefs(conv.id, { archived: !conv.archived }).catch(fail) },
    { id: 's1', label: '', separator: true },
    { id: 'theme', label: 'Chat theme', icon: <Icon name="palette" size={16} />, testid: 'conv-theme', hidden: !canTheme, onSelect: openChatTheme },
    { id: 'jumpdate', label: 'Jump to date…', icon: <Icon name="clock" size={16} />, testid: 'conv-jump-date', hidden: c.variant !== 'header' || !conv.lastMessage, onSelect: () => void jumpToDate(conv) },
    { id: 'gset', label: 'Group settings', icon: <Icon name="settings" size={16} />, testid: 'group-settings-button', hidden: !c.onGroupSettings, onSelect: () => c.onGroupSettings?.() },
    { id: 'details', label: 'Chat details', icon: <InfoGlyph size={16} />, testid: 'conv-details', hidden: c.variant !== 'header', onSelect: () => c.onDetails?.() },
    { id: 's2', label: '', separator: true },
    { id: 'block', label: c.blocked ? 'Unblock' : 'Block user', icon: <Icon name="ban" size={16} />, danger: true, testid: 'block-user', hidden: !other, onSelect: () => other && void toggleBlockUser(other, c.blocked) },
    { id: 'leave', label: 'Leave group', icon: <Icon name="logout" size={16} />, danger: true, testid: 'conv-leave', hidden: !isGroup, onSelect: () => void leaveGroup(conv, meId).catch(fail) },
  ]
}

export function notifyItems(conv: Conversation, back: () => void): MenuItemDef[] {
  const level = notifyLevel(conv)
  return [
    ...LEVELS.map((lvl): MenuItemDef => ({
      id: lvl,
      label: NOTIFY_LABEL[lvl],
      icon: lvl === 'none' ? <BellOffGlyph size={16} /> : lvl === 'mentions' ? <Icon name="at" size={16} /> : <Icon name="bell" size={16} />,
      checked: lvl === level,
      testid: `notify-${lvl}`,
      onSelect: () => { if (lvl !== level) void setNotifyLevel(conv, lvl).catch(fail) },
    })),
    { id: 's', label: '', separator: true },
    { id: 'back', label: 'Back', icon: <Icon name="chevron-left" size={16} />, keepOpen: true, onSelect: back },
  ]
}

/** A conversation menu anchored to a button or a point. Notification levels swap in place (Back returns). */
export function ConvMenuFloat({ anchor, onClose, extra, ...c }: Ctx & { anchor: Anchor; onClose: () => void; extra?: MenuItemDef[] }) {
  const [view, setView] = useState<'main' | 'notify'>('main')
  const items = view === 'main' ? [...(extra ?? []), ...mainItems(c, () => setView('notify'))] : notifyItems(c.conv, () => setView('main'))
  return <FloatMenu anchor={anchor} onClose={onClose} label={view === 'main' ? 'Conversation options' : 'Notifications'} items={items} />
}
