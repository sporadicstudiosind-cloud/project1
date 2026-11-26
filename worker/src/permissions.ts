// SillyChat v4 roles and permissions. Pure (no I/O): shared by the routes, the hub tagging and the serializers.
// Same keys, ranks and defaults as server/ (docs/SPEC-v4.md "Roles & hierarchy" and "Permissions").

export const ROLES = ['owner', 'admin', 'mod', 'user'] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { owner: 3, admin: 2, mod: 1, user: 0 };

/** Grantable permission keys (the owner's role_permissions setting can grant these to admin and mod). */
export const ALL_KEYS = [
  'view_dashboard', 'view_users', 'edit_users', 'ban_users', 'suspend_users', 'delete_users', 'reset_passwords',
  'logout_users', 'manage_roles', 'review_flags', 'view_conversations', 'hide_messages', 'delete_messages',
  'manage_settings', 'manage_ai', 'manage_blocklist', 'manage_invites', 'broadcast', 'view_audit', 'export_data',
  'view_system', 'view_analytics',
] as const;
export type PermKey = (typeof ALL_KEYS)[number];

/** Never grantable: the owner holds these implicitly. */
export const OWNER_ONLY = ['manage_permissions', 'manage_safety', 'transfer_ownership'] as const;

export const MOD_DEFAULTS: readonly PermKey[] = [
  'view_dashboard', 'view_users', 'suspend_users', 'logout_users', 'review_flags', 'hide_messages', 'delete_messages', 'view_audit',
];

export interface RolePermissions { admin: string[]; mod: string[] }

// Analytics is owner-only unless the owner grants it; everything else defaults on for admins.
export const DEFAULT_ROLE_PERMISSIONS: RolePermissions = { admin: ALL_KEYS.filter((k) => k !== 'view_analytics'), mod: [...MOD_DEFAULTS] };

const GRANTABLE = new Set<string>(ALL_KEYS);
const KNOWN = new Set<string>([...ALL_KEYS, ...OWNER_ONLY]);

/** True for every key a role_permissions list may name (grantable or owner-only). Anything else is a 400. */
export const isKnownPermission = (k: string) => KNOWN.has(k);

export const rankOf = (role: string | null | undefined): number => RANK[role as Role] ?? 0;
/** Staff = any moderation role (owner, admin, mod). */
export const isStaff = (role: string | null | undefined) => rankOf(role) >= 1;
/** Admin-tier = owner or admin. Used for maintenance bypass and conversation-level admin overrides. */
export const isSiteAdmin = (role: string | null | undefined) => rankOf(role) >= 2;

function grantable(list: readonly string[]): string[] {
  return [...new Set(list.filter((k) => GRANTABLE.has(k)))];
}

/** Tolerant reader for the stored role_permissions value: missing or malformed lists fall back to the defaults. */
export function normalizeRolePermissions(v: unknown): RolePermissions {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const pick = (list: unknown, fallback: readonly string[]) =>
    Array.isArray(list) ? grantable(list.filter((k): k is string => typeof k === 'string')) : [...fallback];
  return { admin: pick(o.admin, DEFAULT_ROLE_PERMISSIONS.admin), mod: pick(o.mod, DEFAULT_ROLE_PERMISSIONS.mod) };
}

/**
 * Effective permission list for a role. The owner has every key (grantable and owner-only). Admin and mod get the
 * configured lists (owner-only keys are dropped even if stored). A user has none.
 */
export function effectivePermissions(role: string | null | undefined, rp: RolePermissions = DEFAULT_ROLE_PERMISSIONS): string[] {
  if (role === 'owner') return [...ALL_KEYS, ...OWNER_ONLY];
  if (role === 'admin') return grantable(rp.admin);
  if (role === 'mod') return grantable(rp.mod);
  return [];
}

/**
 * Hierarchy: an actor may act on a target only when the actor ranks strictly higher (never equals, never the owner).
 * Self-actions are a separate rule that each route checks itself.
 */
export const canActOn = (actor: { role: string }, target: { role: string }) => rankOf(actor.role) > rankOf(target.role);

/** Roles an actor may assign: owner assigns admin/mod/user; admin assigns mod/user; mod and user assign nothing. */
export function assignableRoles(role: string | null | undefined): Role[] {
  if (role === 'owner') return ['admin', 'mod', 'user'];
  if (role === 'admin') return ['mod', 'user'];
  return [];
}
