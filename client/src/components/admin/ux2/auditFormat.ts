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
      return to === 'user' || !to ? `${who} made ${target} a normal member` : `${who} made ${target} ${to === 'admin' ? 'an admin' : to === 'mod' ? 'a mod' : to === 'trial' ? 'a trial mod' : `the ${to}`}`
    }
    case 'user.reset_strikes':
      return `${who} reset strikes for ${target}`
    case 'user.rename':
      return `${who} renamed ${target}${str(d.displayName) ? ` to "${str(d.displayName)}"` : ''}`
    case 'user.delete':
      return `${who} deleted the account ${str(d.username) ? `@${str(d.username)}` : target}`
    case 'user.restore':
      return `${who} brought back the account ${str(d.username) ? `@${str(d.username)}` : target}`
    case 'user.erase':
      return `${who} erased the account ${str(d.username) ? `@${str(d.username)}` : target} for good`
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
    case 'sanction.add': {
      const did = { warn: 'warned', mute: 'muted', ban: 'banned', limit: 'limited' }[str(d.kind)] ?? 'gave a penalty to'
      const m = num(d.minutes)
      return `${who} ${did} ${target}${m ? ` for ${m % 1440 === 0 ? `${m / 1440} d` : m % 60 === 0 ? `${m / 60} h` : `${m} min`}` : ''}`
    }
    case 'conversation.read_only':
      return d.on === false || d.to === 0 || d.to === false ? `${who} let everyone write in ${target} again` : `${who} made ${target} read-only`
    default: {
      const say = SAY[e.action]
      if (say) return `${who} ${say.replace('%', target)}`
      return e.targetType || e.target?.type ? `${who}: ${humanKey(e.action).toLowerCase()}, ${target}` : `${who}: ${humanKey(e.action).toLowerCase()}`
    }
  }
}

/** The same sentence without who did it: "Banned Omar for 1 d". */
export function actionLine(action: string, target: string | null, details?: Record<string, unknown> | null): string {
  const t = auditSentence({ id: 0, action, admin: { id: 0, displayName: '\u0001' }, target: target ? { type: 'x', id: null, label: target } : null, targetType: null, targetId: null, details: details ?? {}, createdAt: 0 } as unknown as AuditEntry).replace(/^\u0001:?\s*/, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Plain sentences for the rest ("%" is who or what it was done to). */
const SAY: Record<string, string> = {
  'sanction.revoke': 'lifted a penalty on %',
  'user.verified': 'gave % the verified tick',
  'user.unverified': 'took the verified tick from %',
  'user.edit': 'edited the account of %',
  'user.credits': 'gave credits to %',
  'user.tag_on': 'gave a title to %',
  'user.tag_off': 'took a title from %',
  'user.pfp_effect_on': 'gave a picture effect to %',
  'user.pfp_effect_off': 'took a picture effect from %',
  'user.custom_role_add': 'gave a custom role to %',
  'user.custom_role_remove': 'took a custom role from %',
  'user.name_locked': 'locked the name of %',
  'user.name_unlocked': 'unlocked the name of %',
  'user.name_hold': 'hid the name of %',
  'user.name_hold_approved': 'approved the name of %',
  'user.name_reset': 'reset the name of %',
  'user.note': 'wrote a staff note on %',
  'user.warning': 'warned %',
  'user.theme_grant': 'gave a theme to %',
  'user.view_as': 'viewed the site as %',
  'site.logout_all': 'signed everyone out',
  'announcement.post': 'posted an announcement',
  'invite.create': 'made an invite code',
  'user.alts_view': 'looked for alt accounts of %',
  'user.impersonate_view': 'opened a snapshot of %',
  'messages.purge': 'hid messages from %',
  'message.edit_history': 'looked at the edits of a message',
  'conversation.spectate': 'watched % live',
  'site.update': 'changed the emergency switches',
  'site.approval': 'changed what waits for the owner',
  'site.party': 'filled every screen with a party',
  'site.rain': 'made it rain credits',
  'audit.undo': 'undid a staff action',
  'user.ai_exempt_on': 'let % skip the AI check',
  'user.ai_exempt_off': 'turned the AI check back on for %',
  'staff.freeze': 'paused the powers of %',
  'staff.unfreeze': 'gave % their powers back',
  'staff.freeze_all': 'paused every staff member',
  'staff.unfreeze_all': 'gave all staff their powers back',
  'staff.lend': 'lent % a power',
  'staff.lend_end': 'took a lent power back from %',
  'staff.request_ok': 'said yes to a request from %',
  'staff.request_no': 'said no to a request from %',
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
  { value: 'user.restore', label: 'Bring back account' },
  { value: 'user.erase', label: 'Erase account early' },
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
  { value: 'conversation.read_only', label: 'Read-only chat' },
  { value: 'staff.', label: 'Your powers' },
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
