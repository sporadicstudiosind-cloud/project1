import { Hono } from 'hono';
import { assertNameAllowed, liftNameHold, NAME_HELD_MESSAGE, NAME_LOCKED_MESSAGE } from '../name-holds';
import { crCol, profileStats } from '../custom-roles';
import { z } from 'zod';
import type { AppEnv, UserRow } from '../env';
import { first, all, stmt } from '../db';
import { toPublicUser, toMe } from '../serialize';
import { emitToUsers } from '../hub';
import { getSetting, permissionsFor, basePermissionsFor } from '../settings';
import { requireAuth, query, body, online, later, HttpError, type Ctx } from '../http';
import { usernameSchema } from '../validation';
import { isStaff, staffActionsFor, assignableRoles, canViewStaffInfo } from '../permissions';
import { canUseTheme, earnedBadges, themeState } from '../themes';
import { prefsSchema, mergePrefs, bannerColorSchema } from '../prefs'; // ---- prefs ----

const r = new Hono<AppEnv>();
r.use('*', requireAuth);

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const searchQuery = z.object({
  q: z.string().trim().max(64).default(''),
});

const patchMeSchema = z.object({
  displayName: z.string().trim().min(1).max(40).optional(),
  username: usernameSchema.optional(), // same rules as register; honors allow_username_change
  bio: z.string().max(4000).refine((s) => s.trim().split(/\s+/).filter(Boolean).length <= 500, 'Bio can be at most 500 words').optional(),
  avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color').optional(),
  avatarUrl: z.string().max(2048)
    .regex(/^(https?:\/\/|\/(?![\/\\]))/, 'must be an http(s) or root-relative URL')
    .nullable()
    .optional(),
  status: z.enum(['online', 'away', 'dnd', 'invisible']).optional(),
  readReceipts: z.boolean().optional(),
  discoverable: z.boolean().optional(),
  theme: z.string().max(32).nullable().optional(), // palette id or null (Auto); must be unlocked
  prefs: prefsSchema.optional(), // ---- prefs ---- partial; merged into the stored prefs
  bannerColor: bannerColorSchema.nullable().optional(), // ---- prefs ----
  customStatus: z.object({
    text: z.string().trim().max(80).default(''),
    emoji: z.string().trim().max(16).default(''),
    expiresAt: z.number().int().positive().nullable().default(null),
  }).nullable().optional(),
});

const PATCH_COLUMNS = {
  displayName: 'display_name',
  bio: 'bio',
  avatarColor: 'avatar_color',
  avatarUrl: 'avatar_url',
  status: 'status',
  readReceipts: 'read_receipts',
  discoverable: 'discoverable',
  theme: 'theme',
  bannerColor: 'banner_color', // ---- prefs ----
} as const;

// GET /api/users/search?q=  (declared before /:id so "search" is not treated as an id)
r.get('/search', async (c: Ctx) => {
  const { q } = query(c, searchQuery);
  if (!q) return c.json({ users: [] });
  const me = c.get('user');
  const esc = escapeLike(q);
  const contains = `%${esc}%`;
  const prefix = `${esc}%`;
  const rows = await all<UserRow>(c.env.DB, `
    SELECT users.*, ${crCol('users')} FROM users
    WHERE id != ? AND banned_at IS NULL AND name_held_at IS NULL AND (discoverable != 0 OR ? OR EXISTS (SELECT 1 FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.user_id = users.id AND b.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1))) AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY
      CASE WHEN username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
      username COLLATE NOCASE
    LIMIT 20`, me.id, isStaff(me.role) ? 1 : 0, me.id, contains, contains, prefix, prefix);
  const on = await online(c);
  return c.json({ users: rows.map((u) => toPublicUser(u, on)) });
});

// GET /api/users/suggested -> people to start a chat with: most messages exchanged with you, then most shared
// conversations, then everyone else (public profiles, not banned) by recent activity.
r.get('/suggested', async (c) => {
  const me = c.get('user').id;
  const rows = await all<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u
    LEFT JOIN (
      SELECT b.user_id AS uid, COUNT(DISTINCT a.conversation_id) AS shared
      FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id AND b.user_id != a.user_id
      WHERE a.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1) GROUP BY b.user_id
    ) s ON s.uid = u.id
    LEFT JOIN (
      SELECT CASE WHEN m.user_id = ? THEN b.user_id ELSE m.user_id END AS uid, COUNT(*) AS msgs
      FROM messages m
      JOIN conversation_members a ON a.conversation_id = m.conversation_id AND a.user_id = ?
      JOIN conversation_members b ON b.conversation_id = m.conversation_id AND b.user_id != a.user_id
      WHERE m.deleted_at IS NULL AND m.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1) AND (m.user_id = a.user_id OR m.user_id = b.user_id)
      GROUP BY uid
    ) x ON x.uid = u.id
    WHERE u.id != ? AND u.banned_at IS NULL AND u.name_held_at IS NULL AND (u.discoverable != 0 OR s.shared IS NOT NULL)
    ORDER BY COALESCE(x.msgs, 0) DESC, COALESCE(s.shared, 0) DESC, u.last_seen DESC, u.id DESC
    LIMIT 20`, me, me, me, me);
  const on = await online(c);
  return c.json({ users: rows.map((u) => toPublicUser(u, on)!) });
});

// GET /api/users/discover?q=&offset= -> public (discoverable), non-banned members, online first
const discoverQuery = z.object({ q: z.string().trim().max(64).default(''), offset: z.coerce.number().int().min(0).max(100000).default(0) });
r.get('/discover', async (c) => {
  const { q, offset } = query(c, discoverQuery);
  const me = c.get('user');
  const like = `%${escapeLike(q)}%`;
  const rows = await all<UserRow>(c.env.DB, `SELECT users.*, ${crCol('users')} FROM users WHERE id != ? AND discoverable != 0 AND banned_at IS NULL AND name_held_at IS NULL
    AND (? = '' OR username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY CASE WHEN status = 'invisible' THEN NULL ELSE last_seen END DESC, id DESC LIMIT 31 OFFSET ?`, me.id, q, like, like, offset);
  const on = await online(c);
  const users = rows.slice(0, 30).map((u) => ({ ...toPublicUser(u, on)!, createdAt: u.created_at }))
    .sort((a, b) => Number(b.online) - Number(a.online));
  return c.json({ users, hasMore: rows.length > 30 });
});

// GET /api/users/:id — profile: public fields + createdAt, and the conversations the viewer shares with them.
r.get('/:id', async (c) => {
  const raw = c.req.param('id');
  const id = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const row = Number.isSafeInteger(id)
    ? await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id)
    : null;
  if (!row) throw new HttpError(404, 'User not found');
  const me = c.get('user');
  const [on, mutual] = await Promise.all([
    online(c),
    all<{ id: number; type: string; name: string | null }>(c.env.DB, `SELECT c.id AS id, c.type AS type, c.name AS name FROM conversations c
      JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
      JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
      WHERE c.is_global = 0
      ORDER BY c.updated_at DESC, c.id DESC LIMIT 100`, me.id, row.id),
  ]);
  // Hidden profiles are visible only to people who share a conversation with them, to staff and to themselves.
  if (row.discoverable === 0 && row.id !== me.id && !mutual.length && !isStaff(me.role)) throw new HttpError(404, 'User not found');
  return c.json({
    user: { ...toPublicUser(row, on), createdAt: row.created_at },
    mutualConversations: mutual.map((m) => ({ id: m.id, type: m.type, name: m.name ?? null })),
    badges: await earnedBadges(c.env, row.id),
    // Public stats the user's custom roles turn on (computed here only, never per message).
    customRoleStats: await profileStats(c.env.DB, row, async () => (await themeState(c.env, row.id)).themes.filter((t) => t.unlocked).length),
  });
});

// GET /api/users/:id/staff-actions -> {actions, assignableRoles, requireReason, target}. Same as server/src/routes/users.js:
// the staff actions the caller may take on this person from a profile card ([] for non-staff, yourself and without
// profile_staff_actions). `visible` is canViewStaffInfo; `target` is only sent when visible. The admin endpoints the
// card calls still check everything themselves.
r.get('/:id/staff-actions', async (c) => {
  const raw = c.req.param('id');
  const id = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const row = Number.isSafeInteger(id)
    ? await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id)
    : null;
  if (!row) throw new HttpError(404, 'User not found');
  const me = c.get('user');
  // Staff data on admins/mods/the owner stays hidden from those below them (permissions.canViewStaffInfo): the card
  // then hides its Staff section entirely (visible: false).
  if (me.id === row.id || !canViewStaffInfo(me, row)) return c.json({ actions: [], visible: false });
  const [perms, basePerms, general] = await Promise.all([
    permissionsFor(c.env, me),
    basePermissionsFor(c.env, me.role),
    first<{ id: number }>(c.env.DB, "SELECT id FROM conversations WHERE global_kind = 'general'"),
  ]);
  const actions = staffActionsFor(me, row, perms, basePerms, { generalExists: !!general });
  return c.json({
    visible: true,
    actions,
    assignableRoles: actions.includes('change_role') ? assignableRoles(me.role) : [],
    requireReason: !!(await getSetting(c.env, 'safety_require_reason')),
    target: { id: row.id, role: row.role, bannedAt: row.banned_at ?? null, suspendedUntil: row.suspended_until ?? null, nameLocked: !!row.name_locked },
  });
});

// PATCH /api/users/me
r.patch('/me', async (c) => {
  const input = await body(c, patchMeSchema);
  const me = c.get('user');
  // ---- name holds ---- locked names, held accounts (name fields only) and the name check on a rename.
  const nameChange = (input.username !== undefined && input.username !== me.username)
    || (input.displayName !== undefined && input.displayName !== me.display_name);
  const held = me.name_held_at != null;
  if (held && Object.entries(input).some(([k, v]) => v !== undefined && k !== 'username' && k !== 'displayName')) throw new HttpError(403, NAME_HELD_MESSAGE, { code: 'name_held' });
  if (nameChange && me.name_locked) throw new HttpError(403, NAME_LOCKED_MESSAGE, { code: 'name_locked' });
  if (nameChange || held) await assertNameAllowed(c.env, input.username ?? me.username, input.displayName ?? me.display_name);
  if (input.theme !== undefined && !(await canUseTheme(c.env, me.id, input.theme))) throw new HttpError(403, 'That theme is still locked');
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [key, col] of Object.entries(PATCH_COLUMNS) as [keyof typeof PATCH_COLUMNS, string][]) {
    const v = input[key];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(v);
    }
  }
  if (nameChange && me.verified_at != null) sets.push('verified_at = NULL'); // a new name is not the verified one
  // ---- prefs ----
  if (input.prefs !== undefined) {
    const merged = mergePrefs(me.prefs, input.prefs);
    if (merged === null) throw new HttpError(400, 'prefs: too large');
    sets.push('prefs = ?');
    vals.push(merged);
  }
  // Custom status: null or an empty status clears all three columns; expired statuses are hidden by the serializer.
  if (input.customStatus !== undefined) {
    const cs = input.customStatus;
    if (cs && cs.expiresAt != null && cs.expiresAt <= Date.now()) throw new HttpError(400, 'customStatus.expiresAt: must be in the future');
    const clear = cs == null || (!cs.text && !cs.emoji);
    sets.push('status_text = ?', 'status_emoji = ?', 'status_expires_at = ?');
    vals.push(clear ? null : cs!.text, clear ? null : (cs!.emoji ?? ''), clear ? null : (cs!.expiresAt ?? null));
  }
  // Own @handle: unchanged is a no-op; otherwise the site setting must allow it and the handle must be free (any case).
  if (input.username !== undefined && input.username !== me.username) {
    if ((await getSetting(c.env, 'allow_username_change')) === false) throw new HttpError(403, 'Username changes are turned off');
    const taken = await first(c.env.DB, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?', input.username, me.id);
    if (taken) throw new HttpError(409, 'Username is already taken');
    sets.push('username = ?');
    vals.push(input.username);
  }
  let row: UserRow = me;
  if (sets.length) {
    let updated: UserRow | null;
    try {
      updated = await stmt(c.env.DB, `UPDATE users SET ${sets.join(', ')} WHERE id = ? RETURNING *`, ...vals, me.id).first<UserRow>();
    } catch (e) {
      // Lost a race for the same handle.
      if (/UNIQUE constraint failed/.test((e as Error).message)) throw new HttpError(409, 'Username is already taken');
      throw e;
    }
    if (updated) row = { ...updated, custom_roles_json: me.custom_roles_json }; // RETURNING * has no custom roles column
  }
  // A held account whose new name passed is released (account:updated + user:updated go out with the payload below).
  if (held) {
    await liftNameHold(c.env, me.id, 'renamed', null, false);
    row = { ...row, name_held_at: null, name_held_reason: null };
  }
  const on = await online(c);
  const payload = toPublicUser(row, on);

  // Everyone who shares at least one conversation with the caller, plus the caller.
  later(c, (async () => {
    const shared = await all<{ id: number }>(c.env.DB, `
      SELECT DISTINCT b.user_id AS id
      FROM conversation_members a
      JOIN conversation_members b ON b.conversation_id = a.conversation_id
      WHERE a.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`, me.id);
    const recipients = [...new Set([me.id, ...shared.map((s) => s.id)])];
    await emitToUsers(c.env, recipients, 'user:updated', payload);
  })());

  return c.json({ user: toMe(row, on, await permissionsFor(c.env, row)) });
});

export default r;
