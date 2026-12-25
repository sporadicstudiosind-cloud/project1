import { db } from './db.js';
import { customPermissionKeys, customRolesOf, topCustomPosition } from './custom-roles.js';

// Roles, hierarchy and the permission model (SPEC-v4). Pure data plus DB reads only: no imports from the route layer,
// so settings.js, serialize.js, socket.js and middleware.js can all depend on it without a cycle.

export const ROLES = ['owner', 'admin', 'mod', 'user'];
export const RANK = { owner: 3, admin: 2, mod: 1, user: 0 };

/** Grantable permissions. Admin and mod are configured through the role_permissions setting. */
export const ALL_KEYS = Object.freeze([
  'view_dashboard', 'view_users', 'edit_users', 'ban_users', 'suspend_users', 'delete_users', 'reset_passwords',
  'logout_users', 'manage_roles', 'review_flags', 'view_conversations', 'hide_messages', 'delete_messages',
  'manage_settings', 'manage_ai', 'manage_blocklist', 'manage_invites', 'broadcast', 'view_audit', 'export_data',
  'view_system', 'view_analytics', 'manage_custom_roles', 'assign_custom_roles', 'profile_staff_actions',
  'view_user_graph', 'lock_names', 'spectate_conversations', 'view_deleted_messages',
]);
/** Never grantable: the owner has them implicitly and nobody else can hold them. */
export const OWNER_ONLY = Object.freeze(['manage_permissions', 'manage_safety', 'transfer_ownership']);

const MOD_DEFAULTS = Object.freeze([
  'view_dashboard', 'view_users', 'suspend_users', 'logout_users', 'review_flags', 'hide_messages', 'delete_messages', 'view_audit',
  'view_deleted_messages', // ---- deleted retention ----
  'broadcast', // ---- announcements ---- mods post and delete announcements by default
]);

// Analytics, the social graph and custom-role management are owner-only unless the owner grants them; everything else defaults on for admins.
const ADMIN_OFF = new Set(['view_analytics', 'manage_custom_roles', 'view_user_graph', 'lock_names']);
export const defaultRolePermissions = () => ({ admin: ALL_KEYS.filter((k) => !ADMIN_OFF.has(k)), mod: [...MOD_DEFAULTS] });

export const rankOf = (role) => RANK[role] ?? 0;
export const isStaff = (role) => rankOf(role) >= 1;
export const isOwner = (user) => user?.role === 'owner';
/** Owner or admin: the users who bypass the per-conversation rules that apply to everyone else. */
export const isSiteAdmin = (user) => rankOf(user?.role) >= RANK.admin;

/** Stored role_permissions, normalised: unknown and owner-only keys dropped, missing lists replaced by the defaults. */
export function rolePermissions(settings) {
  const raw = settings?.role_permissions !== undefined ? settings.role_permissions : readStoredRolePermissions();
  const defaults = defaultRolePermissions();
  const pick = (list, fallback) => (Array.isArray(list)
    ? ALL_KEYS.filter((k) => list.includes(k))
    : [...fallback]);
  return { admin: pick(raw?.admin, defaults.admin), mod: pick(raw?.mod, defaults.mod) };
}

function readStoredRolePermissions() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'role_permissions'").get();
    return row ? JSON.parse(row.value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Applies a (possibly partial) role_permissions patch on top of the current values. Owner-only keys are dropped
 * silently; the zod schema has already refused unknown keys.
 */
export function mergeRolePermissions(patch = {}) {
  const current = rolePermissions();
  const clean = (list) => ALL_KEYS.filter((k) => list.includes(k));
  return {
    admin: patch.admin !== undefined ? clean(patch.admin) : current.admin,
    mod: patch.mod !== undefined ? clean(patch.mod) : current.mod,
  };
}

/** Permissions from the base role alone (role_permissions for admin and mod; none for users). */
export function basePermissions(user, settings) {
  const role = user?.role ?? 'user';
  if (role === 'owner') return [...ALL_KEYS, ...OWNER_ONLY];
  if (role !== 'admin' && role !== 'mod') return [];
  const granted = new Set(rolePermissions(settings)[role]);
  return ALL_KEYS.filter((k) => granted.has(k));
}

/** Grantable permissions from the user's custom roles. Owner-only and unknown keys never count, even if stored. */
export function customRolePermissions(user) {
  const keys = customPermissionKeys(user?.id);
  return ALL_KEYS.filter((k) => keys.has(k));
}

/**
 * The permission keys a user effectively holds, in ALL_KEYS order (owner-only keys last for the owner): the base
 * role's permissions plus every held custom role's. `settings` is optional; when given, its role_permissions value is
 * used instead of the stored one.
 */
export function effectivePermissions(user, settings) {
  if (user?.role === 'owner') return [...ALL_KEYS, ...OWNER_ONLY];
  const held = new Set([...basePermissions(user, settings), ...customRolePermissions(user)]);
  return ALL_KEYS.filter((k) => held.has(k));
}

export const can = (user, perm, settings) => effectivePermissions(user, settings).includes(perm);

/** True when the user may open the admin console: any staff role, or any permission from a custom role. */
export const hasConsoleAccess = (user) => isStaff(user?.role) || customRolePermissions(user).length > 0;

/**
 * Custom-role reach: a power that comes only from custom roles works on targets whose base role is 'user' and whose
 * highest custom role sits strictly below the actor's highest. Never on staff, never on yourself.
 */
export const customRoleOutranks = (actor, target) => !!actor && !!target && actor.id !== target.id
  && (target.role ?? 'user') === 'user' && customRolesOf(actor.id).length > 0
  && topCustomPosition(actor.id) > topCustomPosition(target.id);

/**
 * Actor may act on target with `perm`. Base-role powers follow the rank rule (strictly outrank; never equals, superiors
 * or self). A power held only through custom roles follows customRoleOutranks. Without `perm`, either rule suffices.
 */
export function canActOn(actor, target, perm) {
  if (!actor || !target || actor.id === target.id) return false;
  const byRank = rankOf(actor.role) > rankOf(target.role);
  if (perm && !basePermissions(actor).includes(perm)) return customRoleOutranks(actor, target);
  return byRank || customRoleOutranks(actor, target);
}

/** Dismissing an open flag: admins may also clear flags about themselves and other admins, but not a report someone made about them. Mirrored in worker/src/permissions.ts. */
export function canDismissFlag(actor, author, isReport) {
  if (isOwner(actor) || canActOn(actor, author, 'review_flags')) return true;
  return actor.role === 'admin' && author.role === 'admin' && !(isReport && actor.id === author.id);
}

/**
 * Who may VIEW a person's staff-only profile data (moderation notes and flags, the profile card's Staff section).
 * The owner sees everyone. Otherwise the viewer needs console access (a staff role or any custom-role permission) and
 * either strictly outranks the target (admins see mods and users) or the target's base role is plain 'user' (mods and
 * custom-role holders see users only). Admin, mod and owner targets stay hidden from those below them; never yourself
 * (except the owner). Mirrored in worker/src/permissions.ts (canViewStaffInfo).
 */
export function canViewStaffInfo(actor, target) {
  if (!actor || !target) return false;
  if (actor.role === 'owner') return true;
  if (actor.id === target.id || !hasConsoleAccess(actor)) return false;
  return rankOf(actor.role) > rankOf(target.role) || (target.role ?? 'user') === 'user';
}

/** Roles the actor may assign: strictly below their own rank. */
export const assignableRoles = (actor) => ROLES.filter((r) => rankOf(r) < rankOf(actor?.role));

/**
 * Staff actions offered on a profile card (GET /api/users/:id/staff-actions), in display order. Each one uses the same
 * permission and canActOn rule as the admin endpoint it calls, so the card never offers what the server would refuse.
 * Nothing at all without profile_staff_actions (the owner always holds it), and nothing on yourself.
 *   suspend         PATCH /admin/users/:id {suspendedUntil}       suspend_users
 *   ban             PATCH /admin/users/:id {banned}               ban_users
 *   logout          POST  /admin/users/:id/logout-all             logout_users
 *   reset_password  POST  /admin/users/:id/reset-password         reset_passwords
 *   edit            PATCH /admin/users/:id {displayName,username} edit_users
 *   change_role     PATCH /admin/users/:id {role}                 manage_roles (+ a role it may assign other than the current one)
 *   custom_roles    POST/DELETE /admin/users/:id/custom-roles     assign_custom_roles
 *   restore_general POST  /admin/users/:id/general/reset          edit_users (+ #general exists)
 *   lock_name       POST  /admin/users/:id/name-lock {locked}     lock_names
 * Mirrored in worker/src/permissions.ts (staffActionsFor).
 */
export const STAFF_ACTIONS = Object.freeze([
  ['suspend', 'suspend_users'], ['ban', 'ban_users'], ['logout', 'logout_users'], ['reset_password', 'reset_passwords'],
  ['edit', 'edit_users'], ['change_role', 'manage_roles'], ['custom_roles', 'assign_custom_roles'], ['restore_general', 'edit_users'],
  ['lock_name', 'lock_names'],
]);
export function staffActionsFor(actor, target, { generalExists = true } = {}) {
  if (!actor || !target || actor.id === target.id || !can(actor, 'profile_staff_actions') || !canViewStaffInfo(actor, target)) return [];
  const held = new Set(effectivePermissions(actor));
  return STAFF_ACTIONS.filter(([action, perm]) => {
    if (!held.has(perm) || !canActOn(actor, target, perm)) return false;
    if (action === 'change_role') return assignableRoles(actor).some((r) => r !== target.role);
    if (action === 'restore_general') return generalExists;
    return true;
  }).map(([action]) => action);
}

// Settings key -> permission that governs changing it. Anything not listed needs manage_settings,
// except safety_* keys (manage_safety, owner only).
const SETTING_PERMISSION = {
  voice_retention_hours: 'delete_messages', // ---- media ----
  openrouter_api_key: 'manage_ai',
  gemini_api_key: 'manage_ai',
  groq_api_key: 'manage_ai',
  groq_model: 'manage_ai',
  groq_daily_limit: 'manage_ai',
  cerebras_api_key: 'manage_ai',
  cerebras_model: 'manage_ai',
  cerebras_daily_limit: 'manage_ai',
  mistral_api_key: 'manage_ai',
  mistral_model: 'manage_ai',
  mistral_daily_limit: 'manage_ai',
  moderation_enabled: 'manage_ai',
  name_ai_check: 'manage_ai',
  moderation_model: 'manage_ai',
  moderation_provider: 'manage_ai',
  moderation_fallback: 'manage_ai',
  gemini_model: 'manage_ai',
  openrouter_daily_limit: 'manage_ai',
  gemini_daily_limit: 'manage_ai',
  openrouter_zero_retention: 'manage_ai',
  moderation_batch_size: 'manage_ai',
  moderation_batch_wait_seconds: 'manage_ai',
  klipy_api_key: 'manage_ai',
  gifs_enabled: 'manage_ai',
  image_ai_scan: 'manage_ai', image_ai_model: 'manage_ai', image_ai_autohide: 'manage_ai', // ---- image scan ----
  image_ai_autohide_confidence: 'manage_ai', image_ai_daily_limit: 'manage_ai', // ---- image scan ----
  blocklist: 'manage_blocklist',
  severe_filter: 'manage_blocklist',
  registration_open: 'manage_invites',
  registration_mode: 'manage_invites',
  announcement: 'broadcast',
  announcement_starts_at: 'broadcast',
  announcement_ends_at: 'broadcast',
  role_permissions: 'manage_permissions',
  edit_history_visibility: 'manage_safety', // ---- chatfx ----
  deleted_retention_days: 'manage_safety', // ---- deleted retention ---- owner only
  spectating_enabled: 'manage_safety', // ---- spectate ---- owner only: turns live spectating off for everyone but the owner
};

export function permissionForSetting(key) {
  if (SETTING_PERMISSION[key]) return SETTING_PERMISSION[key];
  return key.startsWith('safety_') ? 'manage_safety' : 'manage_settings';
}
