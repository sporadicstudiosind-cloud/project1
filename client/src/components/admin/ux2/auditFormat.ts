import type { AuditEntry } from '../../../types'
import { fmtDateTime } from '../shared'

/** Human sentence for an audit row, e.g. "Alice banned Bob: spam". Falls back to ids when names are missing. */
export function auditAdmin(e: AuditEntry): string {
  if (!e.admin) return 'System'
  return e.admin.displayName || `Admin #${e.admin.id}`
}

export function auditTarget(e: AuditEntry): string {
  if (e.target?.label) return e.target.label
  if (e.target?.type && e.target.id != null) return `${e.target.type} #${e.target.id}`
  if (e.targetType && e.targetId != null) return `${e.targetType} #${e.targetId}`
  return 'an item'
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function auditSentence(e: AuditEntry): string {
  const who = auditAdmin(e)
  const target = auditTarget(e)
  const d = e.details ?? {}
  switch (e.action) {
    case 'user.ban': {
      const reason = str(d.reason).trim()
      return `${who} banned ${target}${reason ? `: ${reason}` : ''}`
    }
    case 'user.unban':
      return `${who} unbanned ${target}`
    case 'user.suspend': {
      const until = num(d.until)
      return `${who} suspended ${target}${until ? ` until ${fmtDateTime(until)}` : ''}`
    }
    case 'user.unsuspend':
      return `${who} lifted the suspension on ${target}`
    case 'user.role': {
      const to = str(d.to)
      return to === 'admin' ? `${who} made ${target} an admin` : `${who} changed ${target} to a regular user`
    }
    case 'user.reset_strikes':
      return `${who} reset strikes for ${target}`
    case 'user.rename':
      return `${who} renamed ${target}${str(d.displayName) ? ` to "${str(d.displayName)}"` : ''}`
    case 'user.delete':
      return `${who} deleted the account ${str(d.username) ? `@${str(d.username)}` : target}`
    case 'user.reset_password':
      return `${who} reset the password for ${target}`
    case 'user.logout_all':
      return `${who} signed ${target} out everywhere`
    case 'message.delete':
      return `${who} deleted a message (${target})`
    case 'message.hide':
      return `${who} hid a message (${target})`
    case 'message.unhide':
      return `${who} made a message visible again (${target})`
    case 'view_conversation':
      return `${who} opened ${target}${str(d.tab) ? ` (${str(d.tab)})` : ''}`
    case 'conversation.rename':
      return `${who} renamed ${target}${str(d.to) ? ` to "${str(d.to)}"` : ''}`
    case 'conversation.slow_mode':
      return `${who} set slow mode in ${target} to ${num(d.to) ?? 0}s`
    case 'conversation.photo_clear':
      return `${who} cleared the group photo of ${target}`
    case 'conversation.member_add':
      return `${who} added ${str(d.username) ? `@${str(d.username)}` : 'someone'} to ${target}`
    case 'conversation.member_remove':
      return `${who} removed ${str(d.username) ? `@${str(d.username)}` : 'a member'} from ${target}${str(d.reason) ? `: ${str(d.reason)}` : ''}`
    case 'conversation.delete':
      return `${who} deleted the conversation ${str(d.name) ? `"${str(d.name)}"` : target}${str(d.reason) ? `: ${str(d.reason)}` : ''}`
    case 'broadcast':
      return `${who} broadcast an announcement`
    case 'settings.update':
      return `${who} changed the settings`
    case 'auto_ban':
      return `Automatic action banned ${target} after repeated strikes`
    case 'auto_suspend':
      return `Automatic action suspended ${target} after repeated strikes`
    default:
      return `${who} ran ${humanKey(e.action)} on ${target}`
  }
}

/** Machine action codes shown as a readable label in the filter and under each sentence. */
export const AUDIT_ACTION_OPTIONS: { value: string; label: string }[] = [
  { value: 'user.ban', label: 'Ban' },
  { value: 'user.unban', label: 'Unban' },
  { value: 'user.suspend', label: 'Suspend' },
  { value: 'user.unsuspend', label: 'Lift suspension' },
  { value: 'user.role', label: 'Role change' },
  { value: 'user.reset_strikes', label: 'Reset strikes' },
  { value: 'user.rename', label: 'Rename' },
  { value: 'user.reset_password', label: 'Reset password' },
  { value: 'user.logout_all', label: 'Sign out everywhere' },
  { value: 'user.delete', label: 'Delete account' },
  { value: 'message.hide', label: 'Hide message' },
  { value: 'message.unhide', label: 'Unhide message' },
  { value: 'message.delete', label: 'Delete message' },
  { value: 'view_conversation', label: 'Open conversation' },
  { value: 'conversation.rename', label: 'Rename conversation' },
  { value: 'conversation.slow_mode', label: 'Conversation slow mode' },
  { value: 'conversation.photo_clear', label: 'Clear group photo' },
  { value: 'conversation.member_add', label: 'Add group member' },
  { value: 'conversation.member_remove', label: 'Remove group member' },
  { value: 'conversation.delete', label: 'Delete conversation' },
  { value: 'broadcast', label: 'Broadcast' },
  { value: 'settings.update', label: 'Settings change' },
]

export function humanKey(key: string): string {
  const spaced = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export interface DetailRow {
  key: string
  value: string
  raw: boolean
}

/** Key/value rows for the expandable details; nested objects stay as pretty JSON. */
export function detailRows(details: Record<string, unknown> | null): DetailRow[] {
  if (!details) return []
  return Object.entries(details).map(([k, v]) => {
    const key = humanKey(k)
    if (v === null || v === undefined || v === '') return { key, value: '—', raw: false }
    if (typeof v === 'boolean') return { key, value: v ? 'Yes' : 'No', raw: false }
    if (typeof v === 'number' && (k === 'until' || k.endsWith('At'))) return { key, value: fmtDateTime(v), raw: false }
    if (typeof v === 'object') return { key, value: JSON.stringify(v, null, 2), raw: true }
    return { key, value: String(v), raw: false }
  })
}
