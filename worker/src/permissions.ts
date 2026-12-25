// SillyChat v4 roles and permissions. Pure (no I/O): shared by the routes, the hub tagging and the serializers.
import { customKeysOf, rolesOf, topPosition } from './custom-roles';
// Same keys, ranks and defaults as server/ (docs/SPEC-v4.md "Roles & hierarchy" and "Permissions").

export const ROLES = ['owner', 'admin', 'mod', 'trial', 'user'] as const;
export type Role = (typeof ROLES)[number];

// trial = trial mod: a probation tier below mod that the owner/admins promote (or drop) after a test period.
const RANK: Record<Role, number> = { owner: 4, admin: 3, mod: 2, trial: 1, user: 0 };

/** Grantable permission keys (the owner's role_permissions setting can grant these to admin and mod). */
export const ALL_KEYS = [
  'view_dashboard', 'view_users', 'edit_users', 'ban_users', 'suspend_users', 'delete_users', 'reset_passwords',
  'logout_users', 'manage_roles', 'review_flags', 'view_conversations', 'hide_messages', 'delete_messages',
  'manage_settings', 'manage_ai', 'manage_blocklist', 'manage_invites', 'broadcast', 'view_audit', 'export_data',
  'view_system', 'view_analytics', 'manage_custom_roles', 'assign_custom_roles', 'profile_staff_actions',
  'view_user_graph', 'lock_names', 'spectate_conversations', 'view_deleted_messages',
  // ---- 1.5 admin ---- (routes/admin-x.ts)
  'issue_warnings', 'mute_users', 'view_timeline', 'view_alts', 'bulk_actions', 'site_control', 'view_usage', 'undo_audit',
  'impersonate_users', 'manage_next_access',
] as const;
export type PermKey = (typeof ALL_KEYS)[number];

/** Never grantable: the owner holds these implicitly. */
export const OWNER_ONLY = ['manage_permissions', 'manage_safety', 'transfer_ownership'] as const;

export const MOD_DEFAULTS: readonly PermKey[] = [
  'view_dashboard', 'view_users', 'suspend_users', 'logout_users', 'review_flags', 'hide_messages', 'delete_messages', 'view_audit',
  'view_deleted_messages', // ---- deleted retention ----
  'broadcast', // ---- announcements ---- mods post and delete announcements by default
  'issue_warnings', 'mute_users', 'view_timeline', // ---- 1.5 admin ---- (mutes are capped at 1 day for mods)
];

/** Trial mods: see reports and hide messages (reversible), nothing permanent. The owner can widen this in Roles. */
export const TRIAL_DEFAULTS: readonly PermKey[] = ['view_dashboard', 'view_users', 'review_flags', 'hide_messages', 'view_audit'];

export interface RolePermissions { admin: string[]; mod: string[]; trial: string[] }

// Analytics, the social graph and custom-role management are owner-only unless the owner grants them; everything else defaults on for admins.
const ADMIN_OFF = new Set<string>(['view_analytics', 'manage_custom_roles', 'view_user_graph', 'lock_names', 'impersonate_users', 'manage_next_access']);
export const DEFAULT_ROLE_PERMISSIONS: RolePermissions = { admin: ALL_KEYS.filter((k) => !ADMIN_OFF.has(k)), mod: [...MOD_DEFAULTS], trial: [...TRIAL_DEFAULTS] };

const GRANTABLE = new Set<string>(ALL_KEYS);
const KNOWN = new Set<string>([...ALL_KEYS, ...OWNER_ONLY]);

/** True for every key a role_permissions list may name (grantable or owner-only). Anything else is a 400. */
export const isKnownPermission = (k: string) => KNOWN.has(k);

export const rankOf = (role: string | null | undefined): number => RANK[role as Role] ?? 0;
/** Staff = any moderation role (owner, admin, mod). */
export const isStaff = (role: string | null | undefined) => rankOf(role) >= RANK.trial;
/** Admin-tier = owner or admin. Used for maintenance bypass and conversation-level admin overrides. */
export const isSiteAdmin = (role: string | null | undefined) => rankOf(role) >= RANK.admin;

function grantable(list: readonly string[]): string[] {
  return [...new Set(list.filter((k) => GRANTABLE.has(k)))];
}

/** Tolerant reader for the stored role_permissions value: missing or malformed lists fall back to the defaults. */
export function normalizeRolePermissions(v: unknown): RolePermissions {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const pick = (list: unknown, fallback: readonly string[]) =>
    Array.isArray(list) ? grantable(list.filter((k): k is string => typeof k === 'string')) : [...fallback];
  return { admin: pick(o.admin, DEFAULT_ROLE_PERMISSIONS.admin), mod: pick(o.mod, DEFAULT_ROLE_PERMISSIONS.mod), trial: pick(o.trial, DEFAULT_ROLE_PERMISSIONS.trial) };
}

/**
 * Permission list of a base role. The owner has every key (grantable and owner-only). Admin and mod get the configured
 * lists (owner-only keys are dropped even if stored). A user has none.
 */
export function basePermissions(role: string | null | undefined, rp: RolePermissions = DEFAULT_ROLE_PERMISSIONS): string[] {
  if (role === 'owner') return [...ALL_KEYS, ...OWNER_ONLY];
  if (role === 'admin') return grantable(rp.admin);
  if (role === 'mod') return grantable(rp.mod);
  if (role === 'trial') return grantable(rp.trial ?? TRIAL_DEFAULTS);
  return [];
}

// ---- owner powers ---- (migration 0051; both columns ride along with `u.*`, so checking them costs no query)
/** The owner paused this person's staff powers: they count as a plain member until un-paused. */
export const isFrozen = (u: unknown): boolean => !!u && (u as any).role !== 'owner' && (u as any).powers_frozen_at != null;
/** Powers that would outlast a loan (they hand out roles) or that do nothing on their own. */
export const NOT_LENDABLE = ['manage_roles', 'manage_custom_roles', 'assign_custom_roles', 'manage_next_access'] as const;
const LENDABLE = new Set<string>(ALL_KEYS.filter((k) => !(NOT_LENDABLE as readonly string[]).includes(k)));
export const isLendable = (k: string) => LENDABLE.has(k);
export interface Loan { perm: string; until: number }
/** Powers lent to this person that have not run out. */
export function loansOf(u: unknown, t = Date.now()): Loan[] {
  const raw = (u as any)?.lent_json;
  if (!raw || isFrozen(u)) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((x) => x && LENDABLE.has(x.perm) && Number(x.until) > t).map((x) => ({ perm: x.perm, until: Number(x.until) })) : [];
  } catch { return []; }
}
/** Powers used from a person's page: lending one also opens the people list while it lasts, or there is nowhere to use it. */
const ON_PEOPLE = new Set(['edit_users', 'ban_users', 'suspend_users', 'delete_users', 'reset_passwords', 'logout_users', 'issue_warnings', 'mute_users', 'view_timeline', 'view_alts', 'bulk_actions', 'impersonate_users', 'lock_names', 'export_data']);
const lentPermissions = (u: unknown): string[] => loansOf(u).flatMap((l) => (ON_PEOPLE.has(l.perm) ? [l.perm, 'view_users'] : [l.perm]));
const hasLoan = (u: unknown, perm: string) => loansOf(u).some((l) => l.perm === perm);

/** Grantable keys from a user row's custom roles (custom_roles_json). Owner-only and unknown keys never count. */
export const customRolePermissions = (u: unknown): string[] => {
  if (isFrozen(u)) return [];
  const keys = customKeysOf(u);
  return ALL_KEYS.filter((k) => keys.has(k));
};

// Each list effectivePermissions returns remembers its base-role part, so toMe can send `basePermissions` (the
// base-role-only list; server/src/serialize.js toMe) without every caller passing the stored role_permissions.
const baseOfList = new WeakMap<string[], string[]>();
/**
 * Effective permissions: the base role's plus every held custom role's (pass the user row as `u`; rows without the
 * custom_roles_json column count as holding none). In ALL_KEYS order, owner-only keys last for the owner.
 */
export function effectivePermissions(role: string | null | undefined, rp: RolePermissions = DEFAULT_ROLE_PERMISSIONS, u?: unknown): string[] {
  if (role === 'owner') {
    const everything = [...ALL_KEYS, ...OWNER_ONLY];
    baseOfList.set(everything, everything);
    return everything;
  }
  const base = isFrozen(u) ? [] : basePermissions(role, rp);
  const held = new Set([...base, ...(u ? customRolePermissions(u) : []), ...lentPermissions(u)]);
  const list = ALL_KEYS.filter((k) => held.has(k));
  baseOfList.set(list, list.filter((k) => base.includes(k)));
  return list;
}

/** The base-role-only part of a list from effectivePermissions (role defaults for a list built elsewhere). */
export const basePermissionsOf = (perms: string[], role: string | null | undefined): string[] =>
  baseOfList.get(perms) ?? basePermissions(role).filter((k) => perms.includes(k));

/** May open the admin console: a staff role, any admin permission from a custom role, or a power on loan. */
export const hasConsoleAccess = (u: { role: string } & object) => !isFrozen(u) && (isStaff(u.role) || customRolePermissions(u).length > 0 || loansOf(u).length > 0);

type Person = { id: number; role: string };
/**
 * Custom-role reach: a power that comes only from custom roles works on targets whose base role is 'user' and whose
 * highest custom role sits strictly below the actor's highest. Never on staff, never on yourself.
 */
export const customRoleOutranks = (actor: Person, target: Person) => actor.id !== target.id
  && (target.role ?? 'user') === 'user' && rolesOf(actor).length > 0 && topPosition(actor) > topPosition(target);

/**
 * Hierarchy: base-role powers need the actor to rank strictly higher (never equals, never the owner). A power held only
 * through custom roles (not in `basePerms`, the actor's base-role list) follows customRoleOutranks. Without `perm`,
 * either rule suffices. Self-actions are a separate rule that each route checks itself.
 */
export function canActOn(actor: Person, target: Person, perm?: string, basePerms?: string[]) {
  if (actor.id === target.id) return false;
  if (isFrozen(actor)) return false;
  const byRank = rankOf(actor.role) > rankOf(target.role);
  // A lent power works by rank for staff; anyone else may only use it on members without powers of their own.
  if (perm && hasLoan(actor, perm) && (byRank || ((target.role ?? 'user') === 'user' && !hasConsoleAccess(target)))) return true;
  if (perm && !(basePerms ?? basePermissions(actor.role)).includes(perm)) return customRoleOutranks(actor, target);
  return byRank || customRoleOutranks(actor, target);
}

/**
 * Dismissing an open flag is lighter than ruling against someone: admins may also clear flags about themselves and about
 * other admins (not the owner). A report somebody else made about you still needs another admin or the owner. Upholding,
 * reopening and every other action keep the strict rank rule (canActOn).
 */
export function canDismissFlag(actor: Person, author: Person, isReport: boolean, basePerms?: string[]) {
  if (actor.role === 'owner' || canActOn(actor, author, 'review_flags', basePerms)) return true;
  return actor.role === 'admin' && !isFrozen(actor) && author.role === 'admin' && !(isReport && actor.id === author.id);
}

/**
 * Who may VIEW a person's staff-only profile data (moderation notes and flags, the profile card's Staff section).
 * The owner sees everyone. Otherwise the viewer needs console access (a staff role or any custom-role permission) and
 * either strictly outranks the target (admins see mods and users) or the target's base role is plain 'user' (mods and
 * custom-role holders see users only). Pass the actor's user row (custom_roles_json). Mirrors
 * server/src/permissions.js canViewStaffInfo.
 */
export function canViewStaffInfo(actor: Person & object, target: Person) {
  if (actor.role === 'owner') return true;
  if (actor.id === target.id || !hasConsoleAccess(actor)) return false;
  return rankOf(actor.role) > rankOf(target.role) || (target.role ?? 'user') === 'user';
}

/** Roles an actor may assign: owner assigns admin/mod/user; admin assigns mod/user; mod and user assign nothing. */
export function assignableRoles(role: string | null | undefined): Role[] {
  if (role === 'owner') return ['admin', 'mod', 'trial', 'user'];
  if (role === 'admin') return ['mod', 'trial', 'user'];
  return [];
}

/**
 * Staff actions offered on a profile card (GET /api/users/:id/staff-actions), in display order. Each uses the same
 * permission and canActOn rule as the admin endpoint it calls. Nothing without profile_staff_actions (the owner always
 * holds it) and nothing on yourself. `perms`/`basePerms` are the actor's effective and base-role lists. Mirrors
 * server/src/permissions.js staffActionsFor (see there for the endpoint each action maps to).
 */
export const STAFF_ACTIONS: readonly (readonly [string, PermKey])[] = [
  ['suspend', 'suspend_users'], ['ban', 'ban_users'], ['logout', 'logout_users'], ['reset_password', 'reset_passwords'],
  ['edit', 'edit_users'], ['change_role', 'manage_roles'], ['custom_roles', 'assign_custom_roles'], ['restore_general', 'edit_users'],
  ['lock_name', 'lock_names'], // POST /admin/users/:id/name-lock {locked}
];
export function staffActionsFor(actor: Person, target: Person, perms: string[], basePerms: string[], opts: { generalExists?: boolean } = {}): string[] {
  if (actor.id === target.id || !perms.includes('profile_staff_actions') || !canViewStaffInfo(actor, target)) return [];
  return STAFF_ACTIONS.filter(([action, perm]) => {
    if (!perms.includes(perm) || !canActOn(actor, target, perm, basePerms)) return false;
    if (action === 'change_role') return assignableRoles(actor.role).some((r) => r !== target.role);
    if (action === 'restore_general') return opts.generalExists !== false;
    return true;
  }).map(([action]) => action);
}
