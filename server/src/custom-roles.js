import { db } from './db.js';

// Custom roles: owner-defined roles with a symbol, name, colour, extra permissions, perks and public profile stats.
// A person can hold several. They never change the base role (owner > admin > mod > user); see permissions.js for
// how their permissions join the base ones and how far a custom-role power reaches. Mirrored in worker/src/custom-roles.ts.
//
// The whole table set is small (at most 25 roles, at most 10 per person), so it is cached in memory and the cache is
// dropped on every write (invalidateCustomRoles). can() and toPublicUser() never touch the database for it.

export const CUSTOM_ROLE_CAPS = Object.freeze({ total: 25, perUser: 10 });
export const PERKS = Object.freeze(['bypass_slow_mode', 'longer_messages', 'bigger_uploads', 'custom_name_color']);
export const STATS = Object.freeze(['member_since', 'messages_sent', 'reactions_received', 'themes_unlocked', 'days_active']);
export const NAME_MAX = 24;
export const SYMBOL_MAX = 4;
/** Message body caps: everyone, and holders of the longer_messages perk. */
export const MESSAGE_MAX = 4000;
export const MESSAGE_MAX_LONG = 8000;
/** Upload caps: everyone, and holders of the bigger_uploads perk. */
export const UPLOAD_MAX = 10 * 1024 * 1024;
export const UPLOAD_MAX_BIG = 25 * 1024 * 1024;

const COLOR_RE = /^#[0-9a-f]{6}$/;

function parseList(text) {
  try { const v = JSON.parse(text); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
function parseObj(text) {
  try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
export const sanitizePerks = (o) => Object.fromEntries(PERKS.map((p) => [p, o?.[p] === true]));
export const sanitizeStats = (list) => STATS.filter((s) => Array.isArray(list) && list.includes(s));

/** Number of user-perceived characters (an emoji with modifiers counts as one). */
export function symbolLength(s) {
  try { return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length; } catch { return [...s].length; }
}
export const isColor = (s) => typeof s === 'string' && COLOR_RE.test(s);

/** A stored row in API shape. `permissions` are as stored; permissions.js filters them to grantable keys. */
export function parseRole(r) {
  return {
    id: r.id, name: r.name, symbol: r.symbol, color: r.color, position: r.position,
    permissions: parseList(r.permissions), perks: sanitizePerks(parseObj(r.perks)), stats: sanitizeStats(parseList(r.stats)),
    createdAt: r.created_at,
  };
}

let cache = null;
export function invalidateCustomRoles() { cache = null; }
function load() {
  if (cache) return cache;
  const roles = new Map();
  for (const r of db.prepare('SELECT * FROM custom_roles ORDER BY position DESC, id').all()) roles.set(r.id, parseRole(r));
  const byUser = new Map();
  for (const a of db.prepare('SELECT user_id, role_id FROM user_custom_roles').all()) {
    const role = roles.get(a.role_id);
    if (!role) continue;
    if (!byUser.has(a.user_id)) byUser.set(a.user_id, []);
    byUser.get(a.user_id).push(role);
  }
  for (const list of byUser.values()) list.sort((a, b) => b.position - a.position || a.id - b.id);
  cache = { roles, byUser };
  return cache;
}

/** Every role, highest position first. */
export const allCustomRoles = () => [...load().roles.values()];
export const customRoleById = (id) => load().roles.get(id) ?? null;
/** The roles a user holds, highest position first. */
export const customRolesOf = (userId) => (userId == null ? [] : load().byUser.get(userId) ?? []);
/** Highest position among the user's roles, or -Infinity when they hold none. */
export const topCustomPosition = (userId) => customRolesOf(userId)[0]?.position ?? -Infinity;
/** Every permission key named by the user's roles (unfiltered: callers drop non-grantable keys). */
export const customPermissionKeys = (userId) => new Set(customRolesOf(userId).flatMap((r) => r.permissions));
export const hasPerk = (userId, perk) => customRolesOf(userId).some((r) => r.perks[perk]);

export const messageMaxFor = (user) => (hasPerk(user?.id, 'longer_messages') ? MESSAGE_MAX_LONG : MESSAGE_MAX);
/** The cap a body breaks for this user, or 0 when it fits. */
export const bodyOverLimit = (user, body) => { const max = messageMaxFor(user); return (body?.length ?? 0) > max ? max : 0; };
export const uploadMaxFor = (user) => (hasPerk(user?.id, 'bigger_uploads') ? UPLOAD_MAX_BIG : UPLOAD_MAX);

/** The compact public part: badges (highest first) and the name colour from the highest role that colours names. */
export function publicCustomRoles(userId) {
  const roles = customRolesOf(userId);
  return {
    customRoles: roles.map((r) => ({ id: r.id, name: r.name, symbol: r.symbol, color: r.color })),
    nameColor: roles.find((r) => r.perks.custom_name_color)?.color ?? null,
  };
}

/** Members per role id. */
export function customRoleCounts() {
  const out = new Map();
  for (const list of load().byUser.values()) for (const r of list) out.set(r.id, (out.get(r.id) ?? 0) + 1);
  return out;
}

/**
 * Public profile stats for a user: the union of the stats their roles enable, in STATS order, as [{key, value}].
 * Only the enabled ones are computed (one statement). `themesUnlocked` is passed in to avoid an import cycle.
 */
export function profileStats(userId, themesUnlocked) {
  const enabled = new Set(customRolesOf(userId).flatMap((r) => r.stats));
  if (!enabled.size) return [];
  const cols = [];
  if (enabled.has('member_since')) cols.push('u.created_at AS member_since');
  if (enabled.has('messages_sent')) cols.push("(SELECT COUNT(*) FROM messages WHERE user_id = u.id AND kind = 'user') AS messages_sent");
  if (enabled.has('reactions_received')) cols.push('(SELECT COUNT(*) FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.user_id = u.id AND r.user_id != u.id) AS reactions_received');
  if (enabled.has('days_active')) cols.push("(SELECT COUNT(DISTINCT CAST(created_at / 86400000 AS INTEGER)) FROM messages WHERE user_id = u.id AND kind = 'user') AS days_active");
  const row = cols.length ? db.prepare(`SELECT ${cols.join(', ')} FROM users u WHERE u.id = ?`).get(userId) ?? {} : {};
  if (enabled.has('themes_unlocked')) row.themes_unlocked = themesUnlocked(userId);
  return STATS.filter((k) => enabled.has(k)).map((key) => ({ key, value: Number(row[key] ?? 0) }));
}
