import { useEffect, useState } from 'react'
import { adminV4Api, type AdminSettingsV4 } from '../../adminApi'
import type { Me, UserRole } from '../../types'

// ---- v4:CLIENT-ADMIN ----
/** Rank mirrors the server: an actor may act on a target only when the actor outranks it. */
export const ROLE_RANK: Record<UserRole, number> = { owner: 4, admin: 3, mod: 2, trial: 1, user: 0 }

export const ROLE_LABEL: Record<UserRole, string> = { owner: 'Owner', admin: 'Admin', mod: 'Mod', trial: 'Trial mod', user: 'User' }

/** Plain-language names for permission keys, used in disabled-control explanations. */
export const PERMISSION_LABEL: Record<string, string> = {
  view_dashboard: 'View dashboard',
  view_users: 'View users',
  edit_users: 'Edit users',
  ban_users: 'Ban users',
  suspend_users: 'Suspend users',
  delete_users: 'Delete users',
  reset_passwords: 'Reset passwords',
  logout_users: 'Sign users out',
  manage_roles: 'Manage roles',
  review_flags: 'Review flags',
  view_conversations: 'View conversations',
  hide_messages: 'Hide messages',
  delete_messages: 'Delete messages',
  manage_settings: 'Manage settings',
  manage_ai: 'Manage AI moderation',
  manage_blocklist: 'Manage blocklist',
  manage_invites: 'Manage invites',
  broadcast: 'Broadcast announcements',
  view_audit: 'View audit log',
  export_data: 'Export data',
  view_system: 'See storage & system status',
  view_analytics: 'See analytics',
  issue_warnings: 'Issue warnings',
  mute_users: 'Mute people',
  view_timeline: 'See a person’s timeline',
  view_alts: 'See possible alt accounts',
  bulk_actions: 'Bulk actions',
  site_control: 'Site controls & lockdown',
  view_usage: 'See database usage',
  undo_audit: 'Undo from the audit log',
  impersonate_users: 'Read-only snapshot of an account',
  manage_next_access: 'Give SillyChat Next access',
  view_user_graph: 'See the social graph',
  manage_custom_roles: 'Manage custom roles',
  assign_custom_roles: 'Assign custom roles',
  profile_staff_actions: 'Use staff actions from profile cards',
  lock_names: 'Lock names',
  spectate_conversations: 'Spectate conversations live',
  view_deleted_messages: 'View deleted messages',
  manage_permissions: 'Manage role permissions (owner only)',
  manage_safety: 'Manage safety settings (owner only)',
  transfer_ownership: 'Transfer ownership (owner only)',
}

/** Staff are owner, admin and mod. (Custom roles can also open the console: see `hasConsole`.) */
export const isStaff = (role: UserRole | null | undefined): boolean => !!role && (ROLE_RANK[role] ?? -1) >= 1
export const isOwner = (me: Pick<Me, 'role'>): boolean => me.role === 'owner'

/** The owner holds every permission implicitly; everyone else needs the key in `me.permissions`. */
export function can(me: Pick<Me, 'role' | 'permissions'>, key: string): boolean {
  return me.role === 'owner' || (me.permissions ?? []).includes(key)
}

/** Any of these opens at least one admin section (keep in step with the `visible` rules in AdminConsole's TABS). */
const CONSOLE_KEYS = ['review_flags', 'view_users', 'view_conversations', 'view_audit', 'view_dashboard', 'view_analytics', 'view_user_graph', 'manage_blocklist', 'manage_settings', 'manage_ai', 'manage_custom_roles', 'manage_invites', 'broadcast', 'delete_messages', 'view_system']
/** True when the account can open at least one section (the sidebar shield only shows then: no empty console). */
export const hasConsoleSections = (me: Pick<Me, 'role' | 'permissions'>): boolean => CONSOLE_KEYS.some((k) => can(me, k))

/** The permission comes from the base role itself (not only a custom role), as the server's basePermissions checks. */
export function canBase(me: Pick<Me, 'role' | 'basePermissions'>, key: string): boolean {
  return me.role === 'owner' || (me.basePermissions ?? []).includes(key)
}

/** Explanation for a disabled control, or null when the permission is held. */
export function missing(me: Pick<Me, 'role' | 'permissions'>, key: string): string | null {
  if (can(me, key)) return null
  return `Needs the "${PERMISSION_LABEL[key] ?? key}" permission. Ask the owner if you need it.`
}

/** Hierarchy rule: the actor's rank must be above the target's. */
export function outranks(actor: UserRole, target: UserRole): boolean {
  return (ROLE_RANK[actor] ?? -1) > (ROLE_RANK[target] ?? 99)
}

/** Roles the actor may assign: strictly below the actor's own rank (owner: admin, mod, user; admin: mod, user). */
export function assignableRoles(actor: UserRole): UserRole[] {
  return (['admin', 'mod', 'trial', 'user'] as UserRole[]).filter((r) => ROLE_RANK[r] < (ROLE_RANK[actor] ?? 0))
}

/**
 * Whether `me` may change the target's name, handle, roles and moderation state. Owners may edit themselves.
 * Someone acting through custom roles reaches plain users only (the server also checks that the target's highest custom
 * role is below theirs).
 */
export function canActOn(me: Pick<Me, 'id' | 'role'> & { customRoles?: unknown[]; loans?: unknown[] }, target: { id: number; role: UserRole }, self = me.id === target.id): boolean {
  if (self) return false
  return outranks(me.role, target.role) || ((!!me.customRoles?.length || !!me.loans?.length) && target.role === 'user')
}

/** Staff powers over a message: the permission, plus the author ranking below you (your own and the owner's reach aside). */
export function canModerate(me: Pick<Me, 'id' | 'role' | 'permissions'> & { customRoles?: unknown[]; loans?: unknown[] }, author: { id: number; role?: UserRole } | null | undefined, key: string): boolean {
  if (!can(me, key)) return false
  return me.role === 'owner' || !author || author.id === me.id || canActOn(me, { id: author.id, role: author.role ?? 'user' })
}

/** Explanation for a target the actor may not act on, or null when allowed. */
export function hierarchyReason(me: Pick<Me, 'id' | 'role'> & { customRoles?: unknown[]; loans?: unknown[] }, target: { id: number; role: UserRole }): string | null {
  if (me.id === target.id) return 'You cannot do this to your own account here.'
  if (target.role === 'owner') return 'The owner account cannot be changed from here.'
  if (!canActOn(me, target)) return 'Only accounts below your role can be changed here.'
  return null
}

export interface SafetyPolicy {
  requireReason: boolean
  destructivePerHour: number
  ownerOnlyDelete: boolean
  transcriptReason: boolean
  notifyOwner: boolean
  allowUsernameChange: boolean
  /** False until the settings have loaded (defaults are the server's defaults). */
  loaded: boolean
}

const DEFAULT_POLICY: SafetyPolicy = {
  requireReason: true,
  destructivePerHour: 20,
  ownerOnlyDelete: true,
  transcriptReason: false,
  notifyOwner: true,
  allowUsernameChange: true,
  loaded: false,
}

/** Reads the safety switches for the console. Defaults match the server until the settings arrive. */
export function useSafety(): SafetyPolicy {
  const [policy, setPolicy] = useState<SafetyPolicy>(DEFAULT_POLICY)
  useEffect(() => {
    let cancelled = false
    adminV4Api
      .settings()
      .then((s: AdminSettingsV4) => {
        if (cancelled) return
        setPolicy({
          requireReason: s.safety_require_reason ?? true,
          destructivePerHour: s.safety_destructive_per_hour ?? 20,
          ownerOnlyDelete: s.safety_owner_only_delete ?? true,
          transcriptReason: s.safety_transcript_reason ?? false,
          notifyOwner: s.safety_notify_owner ?? true,
          allowUsernameChange: s.allow_username_change ?? true,
          loaded: true,
        })
      })
      .catch(() => {
        // Keep the defaults; the tabs show their own errors.
      })
    return () => {
      cancelled = true
    }
  }, [])
  return policy
}
// ---- end v4:CLIENT-ADMIN ----
