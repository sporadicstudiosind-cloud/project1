import { Router } from 'express';
import { z } from 'zod';
import { db, globalConversationId } from '../db.js';
import { requireAuth, validate, HttpError } from '../middleware.js';
import { toPublicUser, toMe, broadcastUserUpdated } from '../serialize.js';
import { isStaff, staffActionsFor, assignableRoles, canViewStaffInfo } from '../permissions.js';
import { getSetting } from '../settings.js';
import { usernameSchema } from './auth.js';
import { assertNameAllowed, liftNameHold, NAME_HELD_MESSAGE, NAME_LOCKED_MESSAGE } from '../name-holds.js';
import { canUseTheme, canUseUltra, earnedBadges, themeState } from '../themes.js';
import { profileStats } from '../custom-roles.js';
import { prefsSchema, mergePrefs, bannerColorSchema } from '../prefs.js'; // ---- prefs ----

const router = Router();
router.use(requireAuth);

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const searchQuery = z.object({
  q: z.string().trim().max(64).default(''),
});

const patchMeSchema = z.object({
  username: usernameSchema.optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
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
};

// GET /api/users/search?q=  (registered before /:id so "search" is not treated as an id)
router.get('/search', validate(searchQuery, 'query'), (req, res) => {
  const q = req.query.q;
  if (!q) return res.json({ users: [] });
  const esc = escapeLike(q);
  const contains = `%${esc}%`;
  const prefix = `${esc}%`;
  const rows = db.prepare(`
    SELECT * FROM users
    WHERE id != ? AND banned_at IS NULL AND name_held_at IS NULL AND (discoverable != 0 OR ? OR EXISTS (SELECT 1 FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.user_id = users.id AND b.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1))) AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY
      CASE WHEN username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
      username COLLATE NOCASE
    LIMIT 20`).all(req.user.id, isStaff(req.user.role) ? 1 : 0, req.user.id, contains, contains, prefix, prefix);
  res.json({ users: rows.map((r) => toPublicUser(r)) });
});

// GET /api/users/suggested -> people to start a chat with: most messages exchanged with you, then most shared
// conversations, then everyone else (public profiles, not banned) by recent activity.
router.get('/suggested', (req, res) => {
  const me = req.user.id;
  const rows = db.prepare(`SELECT u.* FROM users u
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
    LIMIT 20`).all(me, me, me, me);
  res.json({ users: rows.map((r) => toPublicUser(r)) });
});

// GET /api/users/discover?q=&offset=  -> public (discoverable), non-banned members, online first
const discoverQuery = z.object({ q: z.string().trim().max(64).default(''), offset: z.coerce.number().int().min(0).max(100000).default(0) });
router.get('/discover', validate(discoverQuery, 'query'), (req, res) => {
  const { q, offset } = req.query;
  const like = `%${escapeLike(q)}%`;
  const rows = db.prepare(`SELECT * FROM users WHERE id != ? AND discoverable != 0 AND banned_at IS NULL AND name_held_at IS NULL
    AND (? = '' OR username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY CASE WHEN status = 'invisible' THEN NULL ELSE last_seen END DESC, id DESC LIMIT 31 OFFSET ?`)
    .all(req.user.id, q, like, like, offset);
  const users = rows.slice(0, 30).map((r) => ({ ...toPublicUser(r), createdAt: r.created_at }))
    .sort((a, b) => Number(b.online) - Number(a.online));
  res.json({ users, hasMore: rows.length > 30 });
});

// GET /api/users/:id  -> profile + conversations shared with the caller (max 100, newest first)
router.get('/:id', (req, res) => {
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
  const row = Number.isSafeInteger(id) ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : undefined;
  if (!row) throw new HttpError(404, 'User not found');
  const mutual = db.prepare(`SELECT c.id AS id, c.type AS type, c.name AS name FROM conversations c
    JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
    JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
    WHERE c.is_global = 0
    ORDER BY c.updated_at DESC LIMIT 100`).all(req.user.id, row.id);
  // Hidden profiles are visible only to people who share a conversation with them, to staff and to themselves.
  if (row.discoverable === 0 && row.id !== req.user.id && !mutual.length && !isStaff(req.user.role)) throw new HttpError(404, 'User not found');
  res.json({
    user: { ...toPublicUser(row), createdAt: row.created_at },
    mutualConversations: mutual.map((c) => ({ id: c.id, type: c.type, name: c.name })),
    badges: earnedBadges(row.id),
    // Public stats the user's custom roles turn on (computed here only, never per message).
    customRoleStats: profileStats(row.id, (uid) => themeState(uid).themes.filter((t) => t.unlocked).length),
  });
});

// GET /api/users/:id/staff-actions -> {actions, assignableRoles, requireReason, target}. The staff actions the caller may
// take on this person from a profile card (permissions.staffActionsFor; [] for non-staff, for yourself and without the
// profile_staff_actions permission). `visible` says whether the caller may see this person's staff data at all
// (canViewStaffInfo); `target` carries the moderation state the card needs and is only sent when visible. The admin endpoints the card calls still check everything themselves.
router.get('/:id/staff-actions', (req, res) => {
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
  const row = Number.isSafeInteger(id) ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : undefined;
  if (!row) throw new HttpError(404, 'User not found');
  // Staff data on admins/mods/the owner stays hidden from those below them (permissions.canViewStaffInfo): the card
  // then hides its Staff section entirely (visible: false).
  if (row.id === req.user.id || !canViewStaffInfo(req.user, row)) return res.json({ actions: [], visible: false });
  const actions = staffActionsFor(req.user, row, { generalExists: !!globalConversationId('general') });
  res.json({
    visible: true,
    actions,
    assignableRoles: actions.includes('change_role') ? assignableRoles(req.user) : [],
    requireReason: !!getSetting('safety_require_reason'),
    target: { id: row.id, role: row.role, bannedAt: row.banned_at ?? null, suspendedUntil: row.suspended_until ?? null, nameLocked: !!row.name_locked },
  });
});

// PATCH /api/users/me. username is subject to the allow_username_change setting and must be unique (case-insensitive).
router.patch('/me', validate(patchMeSchema), async (req, res) => {
  // ---- name holds ---- locked names, held accounts (name fields only) and the name check on a rename.
  const nameChange = (req.body.username !== undefined && req.body.username !== req.user.username)
    || (req.body.displayName !== undefined && req.body.displayName !== req.user.display_name);
  const held = req.user.name_held_at != null;
  if (held && Object.keys(req.body).some((k) => k !== 'username' && k !== 'displayName')) throw new HttpError(403, NAME_HELD_MESSAGE, { code: 'name_held' });
  if (nameChange && req.user.name_locked) throw new HttpError(403, NAME_LOCKED_MESSAGE, { code: 'name_locked' });
  if (nameChange || held) await assertNameAllowed(req.body.username ?? req.user.username, req.body.displayName ?? req.user.display_name);
  if (req.body.theme !== undefined && !canUseTheme(req.user.id, req.body.theme)) throw new HttpError(403, 'That theme is still locked');
  if (req.body.prefs?.ultra && !canUseUltra(req.user.id, req.body.prefs.ultra)) throw new HttpError(403, 'You do not have that ULTRA effect yet');
  const sets = [];
  const vals = [];
  if (req.body.username !== undefined && req.body.username !== req.user.username) {
    if (getSetting('allow_username_change') === false) throw new HttpError(403, 'Username changes are turned off');
    if (db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(req.body.username, req.user.id)) {
      throw new HttpError(409, 'Username is already taken');
    }
    sets.push('username = ?');
    vals.push(req.body.username);
  }
  for (const [key, col] of Object.entries(PATCH_COLUMNS)) {
    if (req.body[key] !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(typeof req.body[key] === 'boolean' ? (req.body[key] ? 1 : 0) : req.body[key]);
    }
  }
  const cs = req.body.customStatus;
  if (cs !== undefined) {
    if (cs && cs.expiresAt != null && cs.expiresAt <= Date.now()) {
      throw new HttpError(400, 'customStatus.expiresAt: must be in the future');
    }
    // null (or an empty text+emoji) clears the status entirely.
    const clear = cs === null || (!cs.text && !cs.emoji);
    sets.push('status_text = ?', 'status_emoji = ?', 'status_expires_at = ?');
    vals.push(clear ? null : cs.text, clear ? null : cs.emoji, clear ? null : cs.expiresAt);
  }
  // ---- prefs ----
  if (req.body.prefs !== undefined) {
    const merged = mergePrefs(req.user.prefs, req.body.prefs);
    if (merged === null) throw new HttpError(400, 'prefs: too large');
    sets.push('prefs = ?');
    vals.push(merged);
  }
  if (sets.length) {
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, req.user.id);
  }
  // A held account whose new name passed is released (liftNameHold also pushes account:updated + user:updated).
  if (held) liftNameHold(req.app.get('io'), req.user.id, 'renamed');
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);

  // Everyone who shares at least one conversation with the caller (includes the caller).
  broadcastUserUpdated(req.app.get('io'), req.user.id);

  res.json({ user: toMe(row) });
});

export default router;
