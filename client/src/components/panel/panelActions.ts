import { actions } from '../../actions'
import { api, errorMessage, req } from '../../api'
import { blockUser, setConversationPrefs, unblockUser } from '../../featureActions'
import { store } from '../../store'
import type { Conversation, Message, NotifyLevel } from '../../types'
import { confirmDialog, promptDialog, toast } from '../../ui'
import { dispatchJump } from './panelEvents'

/** Notification level for a conversation. Falls back to `muted` for servers that do not send `notify`. */
export function notifyLevelOf(conv: Conversation): NotifyLevel {
  return conv.notify ?? (conv.muted ? 'none' : 'all')
}

export function slowModeOf(conv: Conversation): number {
  return conv.slowModeSeconds ?? 0
}

/** Switches to the conversation if needed, then asks the chat view to scroll to the message. */
export async function jumpTo(conversationId: number, messageId: number): Promise<void> {
  if (store.getState().activeId !== conversationId) {
    await actions.openConversation(conversationId)
    // Let the chat view mount before it hears the jump.
    await new Promise((resolve) => window.setTimeout(resolve, 0))
  }
  dispatchJump({ conversationId, messageId })
}

/** Optimistic per-viewer notification level; re-reads the conversation afterwards. */
export async function changeNotifyLevel(conv: Conversation, level: NotifyLevel): Promise<void> {
  const prev = store.getState().conversations[conv.id] ?? conv
  actions.upsertConversation({ ...prev, notify: level, muted: level === 'none' })
  try {
    await api.setNotify(conv.id, level)
    await actions.fetchConversation(conv.id)
  } catch (err) {
    actions.upsertConversation(prev)
    toast.error(errorMessage(err))
  }
}

/** Group owner/admin: seconds between messages for non-admins (0 = off). */
export async function changeSlowMode(conv: Conversation, seconds: number): Promise<void> {
  const prev = store.getState().conversations[conv.id] ?? conv
  actions.upsertConversation({ ...prev, slowModeSeconds: seconds })
  try {
    const { conversation } = await api.setSlowMode(conv.id, seconds)
    actions.upsertConversation(conversation)
  } catch (err) {
    actions.upsertConversation(prev)
    toast.error(errorMessage(err))
  }
}

/** Site owner: lock or unlock a chat for everyone but the owner and admins. */
export async function changeReadOnly(conv: Conversation, on: boolean): Promise<void> {
  const prev = store.getState().conversations[conv.id] ?? conv
  actions.upsertConversation({ ...prev, readOnly: on })
  try {
    await req('POST', `/admin/x/owner/chats/${conv.id}/read-only`, { on })
  } catch (err) {
    actions.upsertConversation(prev)
    toast.error(errorMessage(err))
  }
}

export async function setPinnedChat(conv: Conversation, pinned: boolean): Promise<void> {
  try {
    await setConversationPrefs(conv.id, { pinned })
  } catch (err) {
    toast.error(errorMessage(err))
  }
}

export async function setArchivedChat(conv: Conversation, archived: boolean): Promise<void> {
  try {
    await setConversationPrefs(conv.id, { archived })
  } catch (err) {
    toast.error(errorMessage(err))
  }
}

export async function setMutedChat(conv: Conversation, muted: boolean): Promise<void> {
  try {
    await actions.setMuted(conv.id, muted)
  } catch (err) {
    toast.error(errorMessage(err))
  }
}

export async function setBlockedUser(userId: number, blocked: boolean): Promise<void> {
  try {
    if (blocked) await blockUser(userId)
    else await unblockUser(userId)
  } catch (err) {
    toast.error(errorMessage(err))
  }
}

/** Runs a group membership change, then re-reads the conversation for this viewer. */
export async function runGroupChange(conversationId: number, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn()
    await actions.fetchConversation(conversationId)
    return true
  } catch (err) {
    toast.error(errorMessage(err))
    return false
  }
}

export async function leaveGroup(conversationId: number, meId: number, onDone: () => void): Promise<void> {
  try {
    await api.removeMember(conversationId, meId)
    actions.removeConversation(conversationId)
    onDone()
  } catch (err) {
    toast.error(errorMessage(err))
  }
}

/** Star or unstar a message; updates the copy in the loaded transcript too. */
export async function setStarred(message: Message, starred: boolean): Promise<void> {
  await api.star(message.id, starred)
  patchLoadedMessage(message.conversationId, message.id, { starred })
}

/** Patches a message already in the store (no-op when the transcript is not loaded). */
export function patchLoadedMessage(conversationId: number, messageId: number, patch: Partial<Message>): void {
  const existing = store.getState().messages[conversationId]?.items.find((m) => m.id === messageId)
  if (existing) store.dispatch({ type: 'messageUpdated', message: { ...existing, ...patch } })
}

/** Asks for a nickname for `member` in this conversation (empty clears it) and saves it. */
export async function promptNickname(conv: Conversation, member: { id: number; displayName: string; nickname?: string | null }, meId: number): Promise<void> {
  const self = member.id === meId
  const value = await promptDialog({
    title: self ? 'Set your nickname' : `Set nickname for ${member.displayName}`,
    label: 'Nickname (only in this conversation; leave empty to clear)',
    initial: member.nickname ?? '',
    placeholder: member.displayName,
    testid: 'nickname-input',
    maxLength: 32,
    confirmLabel: 'Save',
  })
  if (value === null) return
  const next = value.trim()
  if (next === (member.nickname ?? '')) return
  await runGroupChange(conv.id, () => api.setNickname(conv.id, member.id, next === '' ? null : next))
}

/** Group owner/admin power: remove a member after a confirm. Used by the member list and the member's profile card. */
export async function removeGroupMember(conv: Conversation, member: { id: number; displayName: string }): Promise<boolean> {
  const ok = await confirmDialog({
    title: `Remove ${member.displayName}?`,
    body: 'They will lose access to this group until someone adds them back.',
    confirmLabel: 'Remove',
    danger: true,
  })
  if (!ok) return false
  return runGroupChange(conv.id, () => api.removeMember(conv.id, member.id))
}

/** True when the viewer may remove this member from the group (group owner/admin; never the owner or yourself). */
export function canRemoveMember(conv: Conversation, meId: number, member: { id: number; role: string }): boolean {
  if (conv.type !== 'group' || conv.isGlobal) return false
  return (conv.myRole === 'owner' || conv.myRole === 'admin') && member.id !== meId && member.role !== 'owner'
}
