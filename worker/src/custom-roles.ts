import { cached } from './kv-cache';
// Custom roles (port of server/src/custom-roles.js). Owner-defined roles with a symbol, name and colour, extra
// permissions, perks and public profile stats; a person can hold several. They never change the base role.
//
// D1 budget: a user's roles ride along with the user row itself as one correlated subquery column (CR_COL), so the
// auth lookup, message authors and member lists get them without extra queries. Every helper here is pure and reads
// that column; nothing queries per permission check.

export const CUSTOM_ROLE_CAPS = { total: 25, perUser: 10 } as const;
export const PERKS = ['bypass_slow_mode', 'longer_messages', 'bigger_uploads', 'custom_name_color'] as const;
export const STATS = ['member_since', 'messages_sent', 'reactions_received', 'themes_unlocked', 'days_active'] as const;
export type Perk = (typeof PERKS)[number];
export type StatKey = (typeof STATS)[number];
export const NAME_MAX = 24;
export const SYMBOL_MAX = 4;
/** Message body caps: everyone, and holders of the longer_messages perk. */
export const MESSAGE_MAX = 4000;
export const MESSAGE_MAX_LONG = 8000;
/** Upload caps: everyone, and holders of the bigger_uploads perk (R2/S3; the D1 driver keeps its own 1.5 MB cap). */
export const UPLOAD_MAX = 10 * 1024 * 1024;
export const UPLOAD_MAX_BIG = 25 * 1024 * 1024;

export interface HeldRole {
  id: number; name: string; symbol: string; color: string; position: number;
  permissions: string[]; perks: Record<Perk, boolean>; stats: StatKey[];
}

/**
 * SQL column with the roles of user `<alias>.id` as a JSON array (highest position first). Add it to any user SELECT
 * whose rows reach toPublicUser, permissionsFor or canActOn: `SELECT u.*, ${crCol('u')} FROM users u ...`.
 */
export const crCol = (alias = 'u') => `(SELECT json_group_array(json_object('id', r.id, 'name', r.name, 'symbol', r.symbol,
  'color', r.color, 'position', r.position, 'permissions', json(r.permissions), 'perks', json(r.perks), 'stats', json(r.stats)))
  FROM (SELECT cr.* FROM user_custom_roles ucr JOIN custom_roles cr ON cr.id = ucr.role_id WHERE ucr.user_id = ${alias}.id
    ORDER BY cr.position DESC, cr.id) r) AS custom_roles_json`;

export const sanitizePerks = (o: unknown): Record<Perk, boolean> =>
  Object.fromEntries(PERKS.map((p) => [p, (o as Record<string, unknown> | null)?.[p] === true])) as Record<Perk, boolean>;
export const sanitizeStats = (list: unknown): StatKey[] => STATS.filter((s) => Array.isArray(list) && list.includes(s));
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const parse = (text: unknown, fallback: unknown) => {
  if (typeof text !== 'string') return text ?? fallback;
  try { return JSON.parse(text); } catch { return fallback; }
};

/** A stored custom_roles row (or one element of CR_COL) in API shape. */
export function parseRole(r: any): HeldRole {
  return {
    id: r.id, name: r.name, symbol: r.symbol, color: r.color, position: r.position,
    permissions: strList(parse(r.permissions, [])), perks: sanitizePerks(parse(r.perks, {})), stats: sanitizeStats(parse(r.stats, [])),
  };
}

// Parsed once per row object (rows live for one request).
const parsedCache = new WeakMap<object, HeldRole[]>();
/**
 * The roles a user row holds, highest first. Rows loaded without CR_COL read as holding none, so call sites that need
 * them must select the column (or use loadCustomRoles).
 */
export function rolesOf(u: any): HeldRole[] {
  if (!u || typeof u !== 'object') return [];
  const hit = parsedCache.get(u);
  if (hit) return hit;
  const list = (parse(u.custom_roles_json, []) as unknown[] ?? []).filter(Boolean).map(parseRole)
    .sort((a, b) => b.position - a.position || a.id - b.id);
  parsedCache.set(u, list);
  return list;
}
/** True when the row carries the CR_COL column (null means "holds none", undefined means "not loaded"). */
export const hasRolesLoaded = (u: any) => !!u && u.custom_roles_json !== undefined;

/** Loads the custom roles of one user into the row in place (one query) when the row lacks CR_COL. */
export async function loadCustomRoles<T extends { id: number }>(db: D1Database, u: T): Promise<T> {
  if (hasRolesLoaded(u)) return u;
  const row = await db.prepare(`SELECT ${crCol('u')} FROM users u WHERE u.id = ?`).bind(u.id).first<{ custom_roles_json: string | null }>();
  (u as any).custom_roles_json = row?.custom_roles_json ?? '[]';
  return u;
}

export const topPosition = (u: any) => rolesOf(u)[0]?.position ?? -Infinity;
export const customKeysOf = (u: any) => new Set(rolesOf(u).flatMap((r) => r.permissions));
export const hasPerk = (u: any, perk: Perk) => rolesOf(u).some((r) => r.perks[perk]);
export const messageMaxFor = (u: any) => (hasPerk(u, 'longer_messages') ? MESSAGE_MAX_LONG : MESSAGE_MAX);
export const uploadMaxFor = (u: any) => (hasPerk(u, 'bigger_uploads') ? UPLOAD_MAX_BIG : UPLOAD_MAX);

/** The compact public part: badges (highest first) and the name colour from the highest role that colours names. */
export function publicCustomRoles(u: any) {
  const roles = rolesOf(u);
  return {
    customRoles: roles.map((r) => ({ id: r.id, name: r.name, symbol: r.symbol, color: r.color })),
    nameColor: roles.find((r) => r.perks.custom_name_color)?.color ?? u.name_color ?? null, // or the colour bought in the shop
  };
}

/** Number of user-perceived characters (an emoji with modifiers counts as one). */
export function symbolLength(s: string) {
  try { return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length; } catch { return [...s].length; }
}

/**
 * Public profile stats for a user row (with custom_roles_json): the union of the stats their roles enable, in STATS
 * order, as [{key, value}]. Only the enabled ones are computed: one statement, plus themeState when themes_unlocked is on.
 */
export async function profileStats(db: D1Database, u: any, themesUnlocked: () => Promise<number>) {
  const enabled = new Set(rolesOf(u).flatMap((r) => r.stats));
  if (!enabled.size) return [];
  const cols: string[] = [];
  if (enabled.has('member_since')) cols.push('u.created_at AS member_since');
  if (enabled.has('messages_sent')) cols.push("(SELECT COUNT(*) FROM messages WHERE user_id = u.id AND kind = 'user') AS messages_sent");
  if (enabled.has('reactions_received')) cols.push('(SELECT COUNT(*) FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.user_id = u.id AND r.user_id != u.id) AS reactions_received');
  if (enabled.has('days_active')) cols.push("(SELECT COUNT(DISTINCT CAST(created_at / 86400000 AS INTEGER)) FROM messages WHERE user_id = u.id AND kind = 'user') AS days_active");
  const [row, themes] = await Promise.all([
    cols.length ? cached(db, `pstats:${u.id}:${cols.length}:${[...enabled].sort().join(',')}`, 30 * 60_000, () => db.prepare(`SELECT ${cols.join(', ')} FROM users u WHERE u.id = ?`).bind(u.id).first<Record<string, number>>()) : Promise.resolve(null),
    enabled.has('themes_unlocked') ? themesUnlocked() : Promise.resolve(0),
  ]);
  const values: Record<string, number> = { ...(row ?? {}), themes_unlocked: themes };
  return STATS.filter((k) => enabled.has(k)).map((key) => ({ key, value: Number(values[key] ?? 0) }));
}
