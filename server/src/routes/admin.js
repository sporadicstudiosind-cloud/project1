import { earnedBadges } from '../themes.js';
import { sweepVoiceRetention } from '../voice-retention.js'; // ---- media ----
import { wakeModeration } from '../moderation.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, tx, now, courtHidden, globalConversationId } from '../db.js';
import { requireAuth, requireStaff, requirePerm, assertPerm, validate, HttpError } from '../middleware.js';
import { hashPassword, verifyPassword } from '../security.js';
import { recomputeStrikes, serializeFlag, blocklistEntries } from '../moderation.js';
import { matchBlocklist, blocklistEntryError } from '../blocklist.js';
import { toPublicUser, toMe, serializeConversation, serializeMessage, serializeMessageRow, broadcastUserUpdated } from '../serialize.js';
import { getSetting, setSetting, getPublicSettings, audit } from '../settings.js';
import { emitToUser, emitToConversation, isOnline, syncStaffRoom, syncStaffRooms, resyncSpectators } from '../socket.js';
import {
  ALL_KEYS, OWNER_ONLY, ROLES, rankOf, canActOn, canDismissFlag, assignableRoles, isOwner, isSiteAdmin, permissionForSetting, rolePermissions, can,
  mergeRolePermissions, canViewStaffInfo,
} from '../permissions.js';
import customRolesRouter from './custom-roles.js';
import nameHoldsRouter from './name-holds.js'; // ---- name holds ----
import queueRouter from './admin-queue.js'; // ---- mod queue ----
import { isNameFlag, clearNameHoldFor } from '../name-holds.js';
import { invalidateCustomRoles } from '../custom-roles.js';
import { usernameSchema } from './auth.js';
import { THEMES, THEME_IDS, parseGranted } from '../themes.js';
import analyticsRouter from './analytics.js';
import { deviceSummary, applyDeviceAction } from '../devices.js';
import { deviceBanInfo, banUserDevices, unbanUserDevices, sharesDevice } from '../devices.js'; // ---- device ban ----
import systemRouter from './system.js';
import { eraseAccount, kickAccountPurge } from '../account-purge.js'; // ---- account purge ----
import { retainDeletedMessage } from '../deleted-messages.js'; // ---- deleted retention ----

// Mounted at /api/admin by app.js. Every route requires an authenticated staff account (owner, admin or mod) and
// then the permission named on the route (SPEC-v4 "Permissions"). Hierarchy and guardrails are enforced here too.
const router = Router();
// Storage + system status (admin and owner only, its own 403 'Admins only' for everyone else): /api/admin/system/*
router.use('/system', systemRouter);
router.use(requireAuth, requireStaff);
// Owner-only safety analytics (its own 403 for everyone else): /api/admin/analytics/*
router.use('/analytics', analyticsRouter);
// Custom roles: /api/admin/custom-roles* and /api/admin/users/:id/custom-roles*
router.use(customRolesRouter);
// Name holds + name locks: /api/admin/name-holds*, /api/admin/users/:id/name-hold/*, /api/admin/users/:id/name-lock
router.use(nameHoldsRouter);
// Unified mod queue: /api/admin/queue, /api/admin/queue/count
router.use(queueRouter);

const PAGE_SIZE = 50;
// Lazy so moderation.js can be added/changed independently; handlers degrade if it is absent.
const mod = () => import('../moderation.js');
// Throttle for the view_conversation audit: one entry per admin per conversation per hour.
const VIEW_AUDIT_MS = 60 * 60 * 1000;
const viewLog = new Map();
const SECRET_SETTINGS = new Set(['openrouter_api_key', 'gemini_api_key', 'groq_api_key', 'cerebras_api_key', 'mistral_api_key', 'klipy_api_key', 'cf_analytics_token']);
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// Upper bound on CSV exports (users, audit) so one request cannot read the whole database into memory.
const EXPORT_CAP = 100000;
const BLOCKLIST_MAX = 200;
const INVITE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
// Audit actions that count against safety_destructive_per_hour (one audit row per affected user or message).
const DESTRUCTIVE_AUDIT = ['user.ban', 'user.suspend', 'user.delete', 'message.delete'];
// Actions the owner is told about (staff:action) when another staff member performs them.
const NOTIFY_OWNER_ACTIONS = new Set([...DESTRUCTIVE_AUDIT, 'user.reset_password']);
const BULK_PERMISSION = { ban: 'ban_users', unban: 'ban_users', suspend: 'suspend_users', unsuspend: 'suspend_users', logout: 'logout_users' };

// ---------- helpers ----------

const ioOf = (req) => req.app.get('io');

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}

function parseQuery(schema, query) {
  // Empty query values (e.g. ?adminId=&q=) mean "not set".
  const cleaned = Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== ''));
  const r = schema.safeParse(cleaned);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'query'}: ${i.message}`);
  }
  return r.data;
}

const pageField = z.coerce.number().int().min(1).default(1);
const offsetOf = (page) => (page - 1) * PAGE_SIZE;
// Escape LIKE wildcards so user input is matched literally.
const likeTerm = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const LIKE_ESCAPE = "ESCAPE '\\'";

function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

const count = (sql, ...params) => db.prepare(sql).get(...params).n;
const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const msgRow = (id) => db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
const userWithCount = (id) => db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.kind = 'user') AS message_count
  FROM users u WHERE u.id = ?`).get(id);

/** AdminUser: the public user plus moderation/account fields. */
function adminUser(u) {
  return {
    ...toPublicUser(u, { reveal: true }), // staff see a name-held account's real name
    nameHeldAt: u.name_held_at ?? null, nameHeldReason: u.name_held_reason ?? null, nameLocked: !!u.name_locked,
    status: u.status,
    readReceipts: u.read_receipts !== 0,
    createdAt: u.created_at,
    bannedAt: u.banned_at ?? null,
    banReason: u.ban_reason ?? null,
    suspendedUntil: u.suspended_until ?? null,
    strikes: u.strikes ?? 0,
    messageCount: u.message_count ?? 0,
    lastSeen: u.last_seen ?? null,
    grantedThemes: parseGranted(u.granted_themes),
  };
}

const flagSelect = `SELECT f.*, m.hidden_at AS msg_hidden_at
  FROM moderation_flags f LEFT JOIN messages m ON m.id = f.message_id`;

// A flag still keeps a message hidden if it is an open/upheld AI or admin flag, or an upheld user report.
const BLOCKING_FLAG_SQL = `((source IN ('ai','admin') AND status IN ('open','upheld')) OR (source = 'report' AND status = 'upheld'))`;

/** Un-hides a message once no other blocking flag remains on it. */
function unhideIfClear(messageId, exceptFlagId) {
  if (!msgRow(messageId)) return;
  const blocking = db.prepare(`SELECT 1 FROM moderation_flags WHERE message_id = ? AND id != ? AND ${BLOCKING_FLAG_SQL}`)
    .get(messageId, exceptFlagId);
  if (blocking) return;
  db.prepare(`UPDATE messages SET hidden_at = NULL,
    moderation_status = CASE WHEN moderation_status = 'flagged' THEN 'clean' ELSE moderation_status END
    WHERE id = ?`).run(messageId);
}

function upholdFlag(row, adminId) {
  db.prepare("UPDATE moderation_flags SET status = 'upheld', reviewed_by = ?, reviewed_at = ? WHERE id = ?")
    .run(adminId, now(), row.id);
  if (row.message_id && msgRow(row.message_id)) {
    db.prepare("UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?")
      .run(now(), row.message_id);
  }
  recomputeStrikes(row.user_id);
}

function dismissFlag(row, adminId) {
  db.prepare("UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE id = ?")
    .run(adminId, now(), row.id);
  if (row.message_id) unhideIfClear(row.message_id, row.id);
  if (isNameFlag(row)) clearNameHoldFor(row.user_id, adminId); // dismissing a name flag approves the name
  recomputeStrikes(row.user_id);
}

/**
 * Reopens a reviewed flag. The message is un-hidden when no other blocking flag remains, then hidden again if this
 * flag would have hidden it on its own (AI/admin source, hide_flagged on, severity above low). Strikes are recounted.
 */
function reopenFlag(row, adminId) {
  void adminId;
  db.prepare("UPDATE moderation_flags SET status = 'open', reviewed_by = NULL, reviewed_at = NULL WHERE id = ?").run(row.id);
  if (row.message_id && msgRow(row.message_id)) {
    unhideIfClear(row.message_id, row.id);
    const hides = (row.source === 'ai' || row.source === 'admin') && row.severity !== 'low' && !!getSetting('hide_flagged');
    if (hides) {
      db.prepare("UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?")
        .run(now(), row.message_id);
    }
  }
  recomputeStrikes(row.user_id);
}

/** Sends the updated (non-admin view) message to its conversation room. */
function broadcastMessage(io, conversationId, messageId) {
  if (io) emitToConversation(io, conversationId, 'message:updated', serializeMessage(messageId, null));
}

function emitAccount(io, userId) {
  const u = userRow(userId);
  if (u) emitToUser(io, userId, 'account:updated', toMe(u));
}

/** Soft-deletes a message and its reactions (same effect as the author/moderator delete in messages.js). */
function softDeleteMessage(mid, deletedBy) {
  const at = now();
  retainDeletedMessage(mid, deletedBy, at); // ---- deleted retention ---- copy for staff before the wipe
  db.prepare(`UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL
    WHERE id = ?`).run(at, mid);
  db.prepare('DELETE FROM reactions WHERE message_id = ?').run(mid);
  db.prepare('DELETE FROM bookmarks WHERE message_id = ?').run(mid);
}

/** Account deletion (same as routes/auth.js DELETE /account): see account-purge.js. Returns the user's surviving conversations. */
function deleteUserCascade(uid) {
  const memberOf = eraseAccount(uid, { source: 'admin' }); // ---- account purge ----
  invalidateCustomRoles(); // their custom role assignments went with the cascade
  return memberOf;
}

/** CSV cell per RFC 4180, plus a guard against spreadsheet formula injection (leading = + - @ tab CR). */
const CSV_FORMULA = /^[=+\-@\t\r]/;
export function csvCell(value) {
  let s = value == null ? '' : String(value);
  if (CSV_FORMULA.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvLine = (cells) => `${cells.map(csvCell).join(',')}\r\n`;

function sendCsv(res, name, header, rows) {
  res.attachment(name);
  res.type('text/csv; charset=utf-8');
  res.send(csvLine(header) + rows.map(csvLine).join(''));
}
const dateStamp = () => new Date().toISOString().slice(0, 10);

/** Accepts epoch milliseconds or any Date.parse-able string. */
function parseTime(value, name) {
  if (value === undefined) return undefined;
  const s = String(value).trim();
  const n = /^\d+$/.test(s) ? Number(s) : Date.parse(s);
  if (!Number.isFinite(n)) throw new HttpError(400, `${name}: invalid date`);
  return n;
}

/** Nested quantifier such as (a+)+ or (\w*)* : a catastrophic-backtracking shape, refused for admin regexes. */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;

const newBlocklistId = () => `bl_${crypto.randomBytes(6).toString('hex')}`;

// ---- guardrails and hierarchy ---------------------------------------------------------------------------------

/** Throws 400 'Please give a reason' when safety_require_reason is on and the reason is under 3 characters. */
function requireReason(reason) {
  if (!getSetting('safety_require_reason')) return;
  if (String(reason ?? '').trim().length < 3) throw new HttpError(400, 'Please give a reason');
}

/**
 * Throws 403 unless the actor may use `perm` on the target (see permissions.canActOn): base-role powers need a strictly
 * higher rank, powers held only through custom roles reach plain users below the actor's highest custom role.
 */
function assertCanActOn(actor, target, perm) {
  if (!canActOn(actor, target, perm)) throw new HttpError(403, 'You cannot act on this user');
}

/**
 * Message actions (delete/hide/flag review) follow the same hierarchy as account actions: the author must rank below the
 * actor (admins cannot touch each other's or the owner's messages). Your own messages are fine, but nobody except the
 * owner reviews a report about themselves. Messages of removed accounts stay reachable.
 */
function assertMessageReach(actor, authorId, perm) {
  if (isOwner(actor) || authorId == null) return;
  if (authorId === actor.id) {
    if (perm === 'review_flags') throw new HttpError(403, 'Someone above you reviews reports about you');
    return;
  }
  const author = userRow(authorId);
  if (author) assertCanActOn(actor, author, perm);
}

/** The flags among `rows` the actor may dismiss; 403 when none (canDismissFlag). Reports about yourself are left out. */
function dismissable(actor, rows) {
  const out = rows.filter((f) => {
    const author = userRow(f.user_id);
    if (!author || (f.status === 'open' ? canDismissFlag(actor, author, f.source === 'report') : isOwner(actor) || canActOn(actor, author, 'review_flags'))) return true;
    if (author.id === actor.id && actor.role === 'admin' && f.source === 'report') return false;
    throw new HttpError(403, 'You cannot act on this account');
  });
  if (!out.length) throw new HttpError(403, 'Another admin or the owner has to clear a report about you');
  return out;
}

/**
 * Per-actor budget for destructive actions over a rolling hour, counted from the audit log. The owner is exempt and
 * 0 means unlimited. `n` is how many affected users/messages this request would add; exceeding it refuses the whole
 * request with 429 and retryAfter (seconds until the oldest counted action leaves the window).
 */
function assertActionBudget(actor, n) {
  if (isOwner(actor) || n <= 0) return;
  const limit = Number(getSetting('safety_destructive_per_hour')) || 0;
  if (limit <= 0) return;
  const since = now() - HOUR_MS;
  const marks = DESTRUCTIVE_AUDIT.map(() => '?').join(',');
  const used = count(`SELECT COUNT(*) AS n FROM audit_log WHERE admin_id = ? AND created_at >= ? AND action IN (${marks})`,
    actor.id, since, ...DESTRUCTIVE_AUDIT);
  if (used + n <= limit) return;
  const oldest = db.prepare(`SELECT MIN(created_at) AS t FROM audit_log WHERE admin_id = ? AND created_at >= ? AND action IN (${marks})`)
    .get(actor.id, since, ...DESTRUCTIVE_AUDIT).t;
  const retryAfter = oldest ? Math.max(1, Math.ceil((oldest + HOUR_MS - now()) / 1000)) : 3600;
  throw new HttpError(429, `Action limit reached: ${limit} per hour. Try again later or ask the owner to raise it.`, { retryAfter });
}

/** Tells the owner (all their sockets) about a destructive action by another staff member. */
function notifyOwner(req, action, targetType, targetId, label) {
  const actor = req.user;
  if (isOwner(actor) || !NOTIFY_OWNER_ACTIONS.has(action) || !getSetting('safety_notify_owner')) return;
  const owner = db.prepare("SELECT id FROM users WHERE role = 'owner' LIMIT 1").get();
  if (!owner) return;
  emitToUser(ioOf(req), owner.id, 'staff:action', {
    admin: { id: actor.id, displayName: actor.display_name },
    action,
    target: { type: targetType, id: targetId, label },
    at: now(),
  });
}

/** Middleware for PATCH /settings: each key needs its own permission (the owner-only keys need the owner). */
// ---- algo ---- spam_dupe_filter sits with the other pre-send filters (manage_blocklist), like severe_filter; declared here
// rather than in permissions.js so the settings map stays untouched.
const settingPermission = (key) => (key === 'spam_dupe_filter' ? 'manage_blocklist' : permissionForSetting(key));
function requireSettingPerms(req, _res, next) {
  for (const key of Object.keys(req.body ?? {})) assertPerm(req.user, settingPermission(key));
  next();
}

/** Makes a role_permissions patch safe to store: unknown keys were refused by the schema, owner-only keys are dropped. */
const rolePermsSchema = z.strictObject({
  admin: z.array(z.string().max(64)).max(ALL_KEYS.length + OWNER_ONLY.length).optional(),
  mod: z.array(z.string().max(64)).max(ALL_KEYS.length + OWNER_ONLY.length).optional(),
}).superRefine((rp, ctx) => {
  for (const role of ['admin', 'mod']) {
    for (const key of rp[role] ?? []) {
      if (!ALL_KEYS.includes(key) && !OWNER_ONLY.includes(key)) {
        ctx.addIssue({ code: 'custom', path: [role], message: `unknown permission "${key}"` });
      }
    }
  }
});

// ---------- schemas ----------

const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'banned', 'suspended', 'flagged', 'admins', 'staff', 'name_held', 'name_locked']).default('all'),
  page: pageField,
  format: z.enum(['json', 'csv']).default('json'),
});
const flagsQuery = z.object({
  status: z.enum(['open', 'upheld', 'dismissed', 'all']).default('open'),
  source: z.enum(['ai', 'report', 'admin']).optional(),
  severity: z.enum(['low', 'medium', 'high']).optional(),
  category: z.string().trim().min(1).max(64).optional(),
  page: pageField,
});
const conversationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: pageField,
});
const messagesQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().positive().optional(),
  around: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  reason: z.string().trim().max(500).optional(), // required when safety_transcript_reason is on
});
const auditQuery = z.object({
  action: z.string().trim().min(1).max(64).optional(),
  adminId: z.coerce.number().int().positive().optional(),
  from: z.string().trim().max(40).optional(),
  to: z.string().trim().max(40).optional(),
  page: pageField,
  format: z.enum(['json', 'csv']).default('json'),
});
const activityQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(14),
});
const modStatsQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

const patchUserSchema = z.strictObject({
  role: z.enum(['user', 'mod', 'admin']).optional(),
  banned: z.boolean().optional(),
  banReason: z.string().trim().max(500).nullable().optional(),
  reason: z.string().trim().max(500).optional(),          // reason for a ban or suspension (safety_require_reason)
  suspendedUntil: z.number().int().positive().nullable().optional(),
  resetStrikes: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
  username: usernameSchema.optional(),
  bio: z.string().max(4000).refine((s) => s.trim().split(/\s+/).filter(Boolean).length <= 500, 'Bio can be at most 500 words').optional(),
});
const bulkUsersSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(['ban', 'unban', 'suspend', 'unsuspend', 'logout']),
  reason: z.string().trim().max(500).optional(),
  hours: z.number().int().min(1).max(8760).optional(),
});
const noteSchema = z.strictObject({
  body: z.string().trim().min(1).max(2000),
  kind: z.enum(['note', 'warning']).default('note'),
});
const inviteSchema = z.strictObject({
  maxUses: z.number().int().min(1).max(100000).nullable().optional(),
  expiresInHours: z.number().int().min(1).max(8760).nullable().optional(),
  note: z.string().trim().max(200).optional(),
});
const resetPasswordSchema = z.strictObject({ newPassword: z.string().min(8).max(128) });
const reviewSchema = z.strictObject({ action: z.enum(['uphold', 'dismiss', 'reopen']) });
const bulkReviewSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(['uphold', 'dismiss']),
});
const hideSchema = z.strictObject({ hidden: z.boolean() });
const broadcastSchema = z.strictObject({ text: z.string().trim().min(1).max(500) });
const blocklistTestSchema = z.strictObject({ text: z.string().max(5000) });
const transferSchema = z.strictObject({
  userId: z.number().int().positive(),
  password: z.string().min(1).max(128),
});
const deleteUserSchema = z.object({ reason: z.string().trim().max(500).optional() });

const blocklistEntry = z.object({
  id: z.union([z.string().trim().min(1).max(64), z.number().int()]).optional(),
  pattern: z.string().trim().min(1).max(200),
  isRegex: z.boolean().default(false),
  action: z.enum(['flag', 'block']),
  severity: z.enum(['low', 'medium', 'high']).default('medium'),
}).superRefine((e, ctx) => {
  if (e.isRegex && NESTED_QUANTIFIER.test(e.pattern)) {
    ctx.addIssue({ code: 'custom', path: ['pattern'], message: 'nested quantifiers are not allowed in regex patterns' });
    return;
  }
  // Same rules the matcher applies (compiles, length, does not match the empty string).
  const error = blocklistEntryError(e);
  if (error) ctx.addIssue({ code: 'custom', path: ['pattern'], message: error });
});
const blocklistSchema = z.array(blocklistEntry).max(BLOCKLIST_MAX)
  .superRefine((list, ctx) => {
    const seen = new Set();
    list.forEach((e, i) => {
      if (e.id === undefined) return;
      const key = String(e.id);
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: 'duplicate id' });
      seen.add(key);
    });
  })
  .transform((list) => list.map((e) => ({ ...e, id: e.id ?? newBlocklistId() })));

const settingsSchema = z.strictObject({
  moderation_enabled: z.boolean().optional(),
  name_ai_check: z.boolean().optional(),
  openrouter_api_key: z.string().trim().max(200).optional(), // write-only
  moderation_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  moderation_mode: z.enum(['async', 'block']).optional(),
  hide_flagged: z.boolean().optional(),
  strike_threshold: z.number().int().min(0).max(100).optional(),
  suspension_hours: z.number().int().min(1).max(8760).optional(),
  ban_threshold: z.number().int().min(0).max(100).optional(),
  announcement: z.string().trim().max(500).optional(),
  registration_open: z.boolean().optional(),
  registration_mode: z.enum(['open', 'invite', 'closed']).optional(),
  moderation_provider: z.enum(['openrouter', 'gemini', 'groq', 'cerebras', 'mistral']).optional(),
  moderation_fallback: z.boolean().optional(),
  gemini_api_key: z.string().trim().max(200).optional(), // write-only
  klipy_api_key: z.string().trim().max(200).optional(), // write-only
  cf_analytics_token: z.string().trim().max(200).optional(), // write-only
  gifs_enabled: z.boolean().optional(),
  gemini_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  // ---- image scan ---- (manage_ai)
  image_ai_scan: z.boolean().optional(),
  image_ai_model: z.string().trim().min(1).max(120).regex(/^[@\w.\-/:]+$/, 'invalid model id').optional(),
  image_ai_autohide: z.boolean().optional(),
  image_ai_autohide_confidence: z.number().min(0.5).max(1).optional(),
  image_ai_daily_limit: z.number().int().min(0).max(100000).optional(),
  openrouter_daily_limit: z.number().int().min(0).max(1000000).optional(),
  gemini_daily_limit: z.number().int().min(0).max(1000000).optional(),
  openrouter_zero_retention: z.boolean().optional(),
  groq_api_key: z.string().trim().max(200).optional(), // write-only
  groq_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  groq_daily_limit: z.number().int().min(0).max(1000000).optional(),
  cerebras_api_key: z.string().trim().max(200).optional(), // write-only
  cerebras_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  cerebras_daily_limit: z.number().int().min(0).max(1000000).optional(),
  mistral_api_key: z.string().trim().max(200).optional(), // write-only
  mistral_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  mistral_daily_limit: z.number().int().min(0).max(1000000).optional(),
  moderation_batch_size: z.number().int().min(1).max(25).optional(),
  moderation_batch_wait_seconds: z.number().int().min(0).max(300).optional(),
  blocklist: blocklistSchema.optional(),
  maintenance_mode: z.boolean().optional(),
  maintenance_message: z.string().trim().max(300).optional(),
  app_name: z.string().trim().min(1).max(40).optional(),
  accent_color: z.string().trim().regex(/^(#[0-9a-fA-F]{6})?$/, 'must be #rrggbb or empty').optional(),
  welcome_message: z.string().trim().max(500).optional(),
  announcement_starts_at: z.number().int().nonnegative().nullable().optional(),
  announcement_ends_at: z.number().int().nonnegative().nullable().optional(),
  // v4
  role_permissions: rolePermsSchema.optional(),                 // owner only
  safety_require_reason: z.boolean().optional(),                // owner only
  safety_destructive_per_hour: z.number().int().min(0).max(1000).optional(),
  safety_owner_only_delete: z.boolean().optional(),
  safety_transcript_reason: z.boolean().optional(),
  deleted_retention_days: z.number().int().min(0).max(30).optional(), // ---- deleted retention ---- owner only (manage_safety)
  spectating_enabled: z.boolean().optional(),                   // ---- spectate ---- owner only (manage_safety)
  safety_notify_owner: z.boolean().optional(),
  allow_username_change: z.boolean().optional(),
  edit_history_visibility: z.enum(['everyone', 'staff', 'off']).optional(), // ---- chatfx ---- owner only
  severe_filter: z.boolean().optional(),
  chat_send_limit: z.boolean().optional(),
  spam_dupe_filter: z.boolean().optional(), // ---- algo ---- near-duplicate (SimHash) send filter
  default_theme: z.enum(THEME_IDS).optional(),
  themes_unlock_all: z.boolean().optional(),
  voice_retention_hours: z.number().int().min(0).max(8760).optional(), // ---- media ----
}).superRefine((b, ctx) => {
  const { announcement_starts_at: s, announcement_ends_at: e } = b;
  if (typeof s === 'number' && typeof e === 'number' && e <= s) {
    ctx.addIssue({ code: 'custom', path: ['announcement_ends_at'], message: 'must be after announcement_starts_at' });
  }
});

// ---------- audit labels ----------

/** Resolves a human label for an audit target (username, conversation name, message location, invite code). */
function makeLabeler() {
  const cache = new Map();
  const convLabel = (cid) => {
    if (cid == null) return null;
    const key = `conv:${cid}`;
    if (!cache.has(key)) {
      const c = db.prepare('SELECT name FROM conversations WHERE id = ?').get(cid);
      let label = c?.name ?? null;
      if (c && !label) {
        const members = db.prepare(`SELECT u.username FROM conversation_members cm JOIN users u ON u.id = cm.user_id
          WHERE cm.conversation_id = ? ORDER BY cm.joined_at, u.id LIMIT 3`).all(cid).map((m) => m.username);
        label = members.length ? members.join(', ') : null;
      }
      cache.set(key, label ?? `conversation #${cid}`);
    }
    return cache.get(key);
  };
  return (type, id, details = {}) => {
    if (type == null) return null;
    const key = `${type}:${id}`;
    if (cache.has(key)) return cache.get(key);
    let label;
    if (type === 'user') {
      const u = id != null ? db.prepare('SELECT username FROM users WHERE id = ?').get(id) : null;
      label = u?.username ?? details.username ?? `user #${id}`;
    } else if (type === 'conversation') {
      label = convLabel(id);
    } else if (type === 'message') {
      const m = id != null ? db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(id) : null;
      const cid = m?.conversation_id ?? details.conversationId ?? null;
      label = cid != null ? `message in ${convLabel(cid)}` : `message #${id}`;
    } else if (type === 'flag') {
      label = `flag #${id}`;
    } else if (type === 'invite') {
      label = details.code ?? 'invite';
    } else if (type === 'settings') {
      label = 'settings';
    } else {
      label = id != null ? `${type} #${id}` : type;
    }
    cache.set(key, label);
    return label;
  };
}

function serializeAuditRow(r, label) {
  const details = parseJson(r.details, {});
  return {
    id: r.id,
    admin: r.admin_id != null ? { id: r.admin_id, displayName: r.admin_name ?? '' } : null,
    action: r.action,
    target: r.target_type ? { type: r.target_type, id: r.target_id ?? null, label: label(r.target_type, r.target_id, details) } : null,
    targetType: r.target_type ?? null,
    targetId: r.target_id ?? null,
    details,
    createdAt: r.created_at,
  };
}

// ---------- notes and invites ----------

function serializeNote(id) {
  const n = db.prepare(`SELECT n.*, u.display_name AS admin_name FROM user_notes n
    LEFT JOIN users u ON u.id = n.admin_id WHERE n.id = ?`).get(id);
  if (!n) return null;
  return {
    id: n.id,
    userId: n.user_id,
    kind: n.kind,
    body: n.body,
    createdAt: n.created_at,
    admin: n.admin_id != null ? { id: n.admin_id, displayName: n.admin_name ?? '' } : null,
  };
}
const notesOf = (uid) => db.prepare('SELECT id FROM user_notes WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(uid)
  .map((r) => serializeNote(r.id));

function serializeInvite(row) {
  const admin = row.created_by != null ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.created_by) : null;
  const active = (row.expires_at == null || row.expires_at > now()) && (row.max_uses == null || row.uses < row.max_uses);
  return {
    code: row.code,
    note: row.note ?? '',
    maxUses: row.max_uses ?? null,
    uses: row.uses,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at,
    createdBy: row.created_by != null ? { id: row.created_by, displayName: admin?.display_name ?? '' } : null,
    active,
  };
}

// ---------- stats ----------

// GET /stats
router.get('/stats', requirePerm('view_dashboard'), (_req, res) => {
  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  const startOfToday = t0.getTime();
  const onlineUsers = db.prepare('SELECT id FROM users').all().filter((u) => isOnline(u.id)).length;
  res.json({
    users: count('SELECT COUNT(*) AS n FROM users'),
    bannedUsers: count('SELECT COUNT(*) AS n FROM users WHERE banned_at IS NOT NULL'),
    suspendedUsers: count('SELECT COUNT(*) AS n FROM users WHERE suspended_until > ?', now()),
    conversations: count('SELECT COUNT(*) AS n FROM conversations'),
    messages: count('SELECT COUNT(*) AS n FROM messages'),
    messagesToday: count('SELECT COUNT(*) AS n FROM messages WHERE created_at >= ?', startOfToday),
    openFlags: count("SELECT COUNT(*) AS n FROM moderation_flags WHERE status = 'open'"),
    flagsToday: count('SELECT COUNT(*) AS n FROM moderation_flags WHERE created_at >= ?', startOfToday),
    onlineUsers,
  });
});

// GET /stats/activity?days=14 -> one bucket per UTC day, oldest first, zero-filled
router.get('/stats/activity', requirePerm('view_dashboard'), (req, res) => {
  const { days } = parseQuery(activityQuery, req.query);
  const d = new Date();
  const todayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const start = todayUtc - (days - 1) * DAY_MS;
  const buckets = new Map();
  for (let i = 0; i < days; i++) {
    const date = new Date(start + i * DAY_MS).toISOString().slice(0, 10);
    buckets.set(date, { date, messages: 0, signups: 0, flags: 0, activeUsers: 0 });
  }
  const dayOf = (col) => `strftime('%Y-%m-%d', ${col} / 1000, 'unixepoch')`;
  for (const r of db.prepare(`SELECT ${dayOf('created_at')} AS d, COUNT(*) AS messages, COUNT(DISTINCT user_id) AS activeUsers
    FROM messages WHERE created_at >= ? GROUP BY d`).all(start)) {
    const b = buckets.get(r.d);
    if (b) { b.messages = r.messages; b.activeUsers = r.activeUsers; }
  }
  for (const r of db.prepare(`SELECT ${dayOf('created_at')} AS d, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY d`).all(start)) {
    const b = buckets.get(r.d);
    if (b) b.signups = r.n;
  }
  for (const r of db.prepare(`SELECT ${dayOf('created_at')} AS d, COUNT(*) AS n FROM moderation_flags WHERE created_at >= ? GROUP BY d`).all(start)) {
    const b = buckets.get(r.d);
    if (b) b.flags = r.n;
  }
  res.json({ days: [...buckets.values()] });
});

// GET /moderation/stats?days=30 -> flags created in the last N days (rolling window)
router.get('/moderation/stats', requirePerm('view_dashboard'), (req, res) => {
  const { days } = parseQuery(modStatsQuery, req.query);
  const since = now() - days * DAY_MS;
  const byCategory = {};
  for (const r of db.prepare('SELECT categories FROM moderation_flags WHERE created_at >= ?').all(since)) {
    for (const c of parseJson(r.categories, [])) {
      if (typeof c === 'string') byCategory[c] = (byCategory[c] ?? 0) + 1;
    }
  }
  const tally = (col, keys) => {
    const out = Object.fromEntries(keys.map((k) => [k, 0]));
    for (const r of db.prepare(`SELECT ${col} AS k, COUNT(*) AS n FROM moderation_flags WHERE created_at >= ? GROUP BY ${col}`).all(since)) {
      if (r.k in out) out[r.k] = r.n;
    }
    return out;
  };
  const bySource = tally('source', ['ai', 'report', 'admin']);
  const bySeverity = tally('severity', ['low', 'medium', 'high']);
  const byStatus = tally('status', ['open', 'upheld', 'dismissed']);
  const decided = byStatus.upheld + byStatus.dismissed;
  res.json({
    days,
    byCategory,
    bySource,
    bySeverity,
    upheld: byStatus.upheld,
    dismissed: byStatus.dismissed,
    open: byStatus.open,
    dismissRate: decided ? Math.round((byStatus.dismissed / decided) * 1000) / 1000 : 0,
  });
});

// ---------- roles ----------

// GET /roles -> role member counts, the admin/mod permission lists, every grantable key and the owner-only keys.
router.get('/roles', requirePerm('view_users'), (req, res) => {
  if (!isSiteAdmin(req.user)) throw new HttpError(403, 'Owner or admin only'); // mods don't see the permission matrix
  const counts = Object.fromEntries(ROLES.map((r) => [r, 0]));
  for (const r of db.prepare('SELECT role, COUNT(*) AS n FROM users GROUP BY role').all()) {
    if (counts[r.role] !== undefined) counts[r.role] = r.n;
  }
  const rp = rolePermissions();
  res.json({
    roles: ROLES.map((role) => ({ role, rank: rankOf(role), count: counts[role] })),
    permissions: { admin: rp.admin, mod: rp.mod },
    allKeys: [...ALL_KEYS],
    ownerOnly: [...OWNER_ONLY],
  });
});

// ---------- users ----------

// GET /users?q=&filter=&page=  (format=csv exports every match, no paging; needs export_data too)
router.get('/users', requirePerm('view_users'), (req, res) => {
  const { q, filter, page, format } = parseQuery(usersQuery, req.query);
  if (format === 'csv') assertPerm(req.user, 'export_data');
  const where = [];
  const params = [];
  if (q) {
    where.push(`(u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})`);
    params.push(likeTerm(q), likeTerm(q));
  }
  if (filter === 'banned') where.push('u.banned_at IS NOT NULL');
  if (filter === 'suspended') { where.push('u.suspended_until > ?'); params.push(now()); }
  if (filter === 'flagged') where.push("EXISTS (SELECT 1 FROM moderation_flags f WHERE f.user_id = u.id AND f.status != 'dismissed')");
  if (filter === 'admins') where.push("u.role IN ('owner', 'admin')");
  if (filter === 'staff') where.push("u.role != 'user'");
  if (filter === 'name_held') where.push('u.name_held_at IS NOT NULL');
  if (filter === 'name_locked') where.push('u.name_locked = 1');
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  if (format === 'csv') {
    const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.kind = 'user') AS message_count
      FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ?`).all(...params, EXPORT_CAP).map(adminUser);
    audit(req.user.id, 'users.export', null, null, { count: rows.length, filter });
    return sendCsv(res, `users-${dateStamp()}.csv`,
      ['id', 'username', 'displayName', 'role', 'createdAt', 'bannedAt', 'banReason', 'suspendedUntil', 'strikes', 'messageCount', 'lastSeen'],
      rows.map((u) => [u.id, u.username, u.displayName, u.role, new Date(u.createdAt).toISOString(),
        u.bannedAt ? new Date(u.bannedAt).toISOString() : '', u.banReason ?? '',
        u.suspendedUntil ? new Date(u.suspendedUntil).toISOString() : '', u.strikes, u.messageCount,
        u.lastSeen ? new Date(u.lastSeen).toISOString() : '']));
  }

  const total = count(`SELECT COUNT(*) AS n FROM users u ${whereSql}`, ...params);
  const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.kind = 'user') AS message_count
    FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`).all(...params, PAGE_SIZE, offsetOf(page));
  res.json({ users: rows.map(adminUser), total });
});

// POST /users/bulk {ids, action, reason?, hours?} -> {users}. Never includes the acting staff member.
// The whole request is refused (403/400/404/429) if any target fails a check, so nothing is half-applied.
router.post('/users/bulk', validate(bulkUsersSchema), (req, res) => {
  const b = req.body;
  const actor = req.user;
  assertPerm(actor, BULK_PERMISSION[b.action]);
  const ids = [...new Set(b.ids)];
  if (ids.includes(actor.id)) throw new HttpError(400, 'You cannot use bulk actions on yourself');
  const rows = new Map(ids.map((id) => [id, userRow(id)]));
  const missing = ids.filter((id) => !rows.get(id));
  if (missing.length) throw new HttpError(404, `User not found: ${missing.join(', ')}`);
  for (const id of ids) assertCanActOn(actor, rows.get(id), BULK_PERMISSION[b.action]);

  const hours = b.hours ?? (Number(getSetting('suspension_hours')) || 24);
  const reason = b.reason ?? '';
  if (b.action === 'ban' || b.action === 'suspend') requireReason(reason);
  const affected = b.action === 'ban' ? ids.filter((id) => rows.get(id).banned_at == null)
    : b.action === 'suspend' ? ids : [];
  assertActionBudget(actor, affected.length);

  tx(() => {
    for (const uid of ids) {
      const target = rows.get(uid);
      if (b.action === 'ban' && target.banned_at == null) {
        db.prepare('UPDATE users SET banned_at = ?, ban_reason = ?, token_version = token_version + 1 WHERE id = ?').run(now(), reason, uid);
        audit(actor.id, 'user.ban', 'user', uid, { reason });
      } else if (b.action === 'unban' && target.banned_at != null) {
        db.prepare('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(uid);
        audit(actor.id, 'user.unban', 'user', uid, {});
      } else if (b.action === 'suspend') {
        const until = now() + hours * 3600e3;
        db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(until, uid);
        audit(actor.id, 'user.suspend', 'user', uid, { until, reason });
      } else if (b.action === 'unsuspend') {
        db.prepare('UPDATE users SET suspended_until = NULL WHERE id = ?').run(uid);
        audit(actor.id, 'user.unsuspend', 'user', uid, {});
      } else if (b.action === 'logout') {
        db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(uid);
        audit(actor.id, 'user.logout_all', 'user', uid, {});
      }
    }
  });

  const io = ioOf(req);
  for (const uid of ids) {
    if ((b.action === 'ban' || b.action === 'logout') && io) io.in('user:' + uid).disconnectSockets(true);
    emitAccount(io, uid);
  }
  if (b.action === 'ban' || b.action === 'suspend') {
    for (const uid of affected) notifyOwner(req, b.action === 'ban' ? 'user.ban' : 'user.suspend', 'user', uid, rows.get(uid).username);
  }
  res.json({ users: ids.map((id) => adminUser(userWithCount(id))) });
});

// GET /users/:id
// ---- stats ---- GET /users/:id/stats: owner-only per-user statistics (one statement + one 14-day histogram).
const STATS_SQL = `SELECT u.created_at, u.last_seen, u.role, u.strikes,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND kind = 'user' AND deleted_at IS NULL) AS messages,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at > ?2) AS messages7,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at > ?3) AS messages30,
  (SELECT MIN(created_at) FROM messages WHERE user_id = ?1 AND kind = 'user') AS first_message,
  (SELECT MAX(created_at) FROM messages WHERE user_id = ?1 AND kind = 'user') AS last_message,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND deleted_at IS NOT NULL) AS deleted,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND attachment_type LIKE 'image/%' AND attachment_url NOT LIKE 'https://static.klipy.com/%') AS photos,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND attachment_url LIKE 'https://static.klipy.com/%') AS gifs,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND attachment_type LIKE 'audio/%') AS voice,
  (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND command IS NOT NULL) AS commands,
  (SELECT COUNT(*) FROM message_edits WHERE editor_id = ?1) AS edits,
  (SELECT COUNT(*) FROM reactions WHERE user_id = ?1) AS reactions_given,
  (SELECT COUNT(*) FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.user_id = ?1 AND r.user_id != ?1) AS reactions_received,
  (SELECT COUNT(*) FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = ?1 AND c.type = 'dm') AS dms,
  (SELECT COUNT(*) FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = ?1 AND c.type = 'group' AND c.is_global = 0) AS groups_in,
  (SELECT COUNT(*) FROM conversations WHERE created_by = ?1 AND type = 'group') AS groups_started,
  (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != ?1 AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = ?1 AND kind = 'user')) AS people,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1) AS flags_total,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1 AND status = 'open') AS flags_open,
  (SELECT COUNT(*) FROM moderation_flags WHERE user_id = ?1 AND status = 'upheld') AS flags_upheld
FROM users u WHERE u.id = ?1`;
const DAILY_SQL = `SELECT CAST(created_at / 86400000 AS INTEGER) AS day, COUNT(*) AS n FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at > ?2 GROUP BY day`;
router.get('/users/:id/stats', (req, res) => {
  if (!can(req.user, 'view_analytics')) throw new HttpError(403, 'Only the owner can see user statistics');
  const uid = parseId(req.params.id);
  const now = Date.now();
  const r0 = db.prepare(STATS_SQL.replace('FROM users u WHERE', ', u.id AS id FROM users u WHERE')).get(uid, now - 7 * 86400000, now - 30 * 86400000);
  if (!r0) throw new HttpError(404, 'User not found');
  const row = r0;
  const since = now - 14 * 86400000;
  const counts = new Map(db.prepare(DAILY_SQL).all(uid, since).map((d) => [d.day, d.n]));
  const today = Math.floor(now / 86400000);
  const days = Array.from({ length: 14 }, (_, i) => { const d = today - 13 + i; return { day: d * 86400000, count: counts.get(d) ?? 0 }; });
  const badges = earnedBadges(uid);
  res.json({
    user: { id: row.id, createdAt: row.created_at, lastSeen: row.last_seen ?? null, role: row.role, strikes: row.strikes ?? 0 },
    messages: { total: row.messages, last7: row.messages7, last30: row.messages30, firstAt: row.first_message ?? null, lastAt: row.last_message ?? null, deleted: row.deleted, edits: row.edits, commands: row.commands },
    media: { photos: row.photos, gifs: row.gifs, voice: row.voice },
    reactions: { given: row.reactions_given, received: row.reactions_received },
    social: { people: row.people, dms: row.dms, groups: row.groups_in, groupsStarted: row.groups_started },
    moderation: { flags: row.flags_total, open: row.flags_open, upheld: row.flags_upheld },
    badges,
    daily: days,
  });
});
// ---- end stats ----

router.get('/users/:id', requirePerm('view_users'), (req, res) => {
  const uid = parseId(req.params.id);
  const row = userWithCount(uid);
  if (!row) throw new HttpError(404, 'User not found');
  // Moderation history (flags) and staff notes only for people the viewer may see staff data on (canViewStaffInfo).
  const staffInfo = canViewStaffInfo(req.user, row);
  const flags = staffInfo ? db.prepare(`${flagSelect} WHERE f.user_id = ? ORDER BY f.id DESC LIMIT 100`).all(uid).map((r) => serializeFlag(r.id)) : [];
  const conversations = db.prepare(`SELECT c.id, c.type, c.name,
      (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) AS member_count
    FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
    WHERE cm.user_id = ? ORDER BY c.updated_at DESC`).all(uid)
    .map((c) => ({ id: c.id, type: c.type, name: c.name, memberCount: c.member_count }));
  res.json({ user: adminUser(row), flags, conversations, notes: staffInfo ? notesOf(uid) : [], general: generalState(uid), devices: staffInfo ? deviceSummary(uid) : null, ...(staffInfo ? {} : { staffInfoHidden: true }) });
});

// ---- device bans ----
// POST /users/:id/devices {action: 'exempt'|'unexempt'|'clear'} -> {devices}. manage_safety (owner). Exempt links are
// ignored when a device's sign-ups are checked; clear forgets every device this user was seen on.
const deviceActionSchema = z.object({ action: z.enum(['exempt', 'unexempt', 'clear']) });
router.post('/users/:id/devices', requirePerm('manage_safety'), validate(deviceActionSchema), (req, res) => {
  const uid = parseId(req.params.id);
  if (!userRow(uid)) throw new HttpError(404, 'User not found');
  applyDeviceAction(uid, req.body.action);
  audit(req.user.id, `user.devices_${req.body.action}`, 'user', uid, {});
  res.json({ devices: deviceSummary(uid) });
});
// ---- end device bans ----

// ---- device ban ---- (escalation: the device itself is blocked from register, login and sessions). manage_safety (owner).
// GET    /users/:id/device-ban -> {deviceBan: {banned, reason, expiresAt, alts: [{id, username}]}}
// POST   /users/:id/device-ban {reason?, days?: 7|30|null} -> same; bans every device linked to the user, revokes the
//        sessions of every account seen on those devices and drops their sockets.
// DELETE /users/:id/device-ban -> same; lifts them.
const deviceBanSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  days: z.union([z.literal(7), z.literal(30), z.null()]).optional(),
});
function deviceBanTarget(req) {
  const uid = parseId(req.params.id);
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  return target;
}
router.get('/users/:id/device-ban', requirePerm('manage_safety'), (req, res) => {
  res.json({ deviceBan: deviceBanInfo(deviceBanTarget(req).id) });
});
router.post('/users/:id/device-ban', requirePerm('manage_safety'), validate(deviceBanSchema), (req, res) => {
  const target = deviceBanTarget(req);
  if (target.id === req.user.id || sharesDevice(target.id, req.user.id)) {
    throw new HttpError(400, 'One of these devices is also linked to your own account');
  }
  assertCanActOn(req.user, target, 'manage_safety');
  const { reason = '', days = null } = req.body;
  const r = banUserDevices(target.id, req.user.id, { reason, days });
  if (!r) throw new HttpError(400, 'No devices are linked to this account');
  audit(req.user.id, 'device.banned', 'user', target.id, { devices: r.devices, accounts: r.accounts, reason, days });
  const io = ioOf(req);
  for (const id of r.accounts) io?.in('user:' + id).disconnectSockets(true);
  res.json({ deviceBan: deviceBanInfo(target.id) });
});
router.delete('/users/:id/device-ban', requirePerm('manage_safety'), (req, res) => {
  const target = deviceBanTarget(req);
  const n = unbanUserDevices(target.id);
  audit(req.user.id, 'device.unbanned', 'user', target.id, { devices: n });
  res.json({ deviceBan: deviceBanInfo(target.id) });
});
// ---- end device ban ----

/** The user's own #general state: hidden from their sidebar (archived) and their notification level. */
function generalState(uid) {
  const gid = globalConversationId('general');
  const m = gid ? db.prepare('SELECT archived, notify FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(gid, uid) : null;
  return { hidden: !!m?.archived, notify: m?.notify ?? 'mentions' };
}

// POST /users/:id/general/reset -> {general}: unhide #general and put its notifications back to 'mentions'.
router.post('/users/:id/general/reset', requirePerm('edit_users'), (req, res) => {
  const uid = parseId(req.params.id);
  const actor = req.user;
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) { if (!isOwner(actor)) throw new HttpError(403, 'You cannot act on this user'); } else assertCanActOn(actor, target, 'edit_users');
  const gid = globalConversationId('general');
  if (!gid) throw new HttpError(404, '#general does not exist');
  tx(() => {
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify) VALUES (?, ?, 'member', ?, 'mentions')`).run(gid, uid, now());
    db.prepare("UPDATE conversation_members SET archived = 0, notify = 'mentions', muted = 0 WHERE conversation_id = ? AND user_id = ?").run(gid, uid);
    audit(actor.id, 'user.general_reset', 'user', uid, {});
  });
  emitToUser(ioOf(req), uid, 'conversation:updated', serializeConversation(gid, uid));
  res.json({ general: generalState(uid) });
});

// PATCH /users/:id
// Each field needs its permission: displayName/username/bio edit_users, banned/banReason ban_users, suspendedUntil
// suspend_users, role manage_roles, resetStrikes review_flags. A ban or suspension needs a reason (safety_require_reason).
// resetStrikes: strikes become 0 and every non-dismissed flag of the user is marked dismissed
// (reviewedBy = acting staff member); messages hidden only by those flags are un-hidden.
// Editing your own profile is allowed for the owner only; your own role/ban/suspension is always refused.
router.patch('/users/:id', validate(patchUserSchema), (req, res) => {
  const uid = parseId(req.params.id);
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  const b = req.body;
  const actor = req.user;
  const self = uid === actor.id;

  if (b.displayName !== undefined || b.username !== undefined || b.bio !== undefined) assertPerm(actor, 'edit_users');
  if (b.banned !== undefined || b.banReason !== undefined) assertPerm(actor, 'ban_users');
  if (b.suspendedUntil !== undefined) assertPerm(actor, 'suspend_users');
  if (b.role !== undefined) assertPerm(actor, 'manage_roles');
  if (b.resetStrikes) assertPerm(actor, 'review_flags');

  const roleChange = b.role !== undefined && b.role !== target.role;
  const wasBanned = target.banned_at != null;
  const willBan = b.banned === true && !wasBanned;
  const willUnban = b.banned === false && wasBanned;
  const suspending = b.suspendedUntil != null;

  if (self) {
    if (roleChange) throw new HttpError(400, 'You cannot change your own role');
    if (b.banned === true) throw new HttpError(400, 'You cannot ban yourself');
    if (suspending) throw new HttpError(400, 'You cannot suspend yourself');
    if (!isOwner(actor)) throw new HttpError(403, 'You cannot act on this user');
  } else {
    const used = [
      (b.displayName !== undefined || b.username !== undefined || b.bio !== undefined) && 'edit_users',
      (b.banned !== undefined || b.banReason !== undefined) && 'ban_users',
      b.suspendedUntil !== undefined && 'suspend_users',
      b.role !== undefined && 'manage_roles',
      b.resetStrikes && 'review_flags',
    ].filter(Boolean);
    if (!used.length) assertCanActOn(actor, target);
    for (const perm of used) assertCanActOn(actor, target, perm);
    if (roleChange && !assignableRoles(actor).includes(b.role)) throw new HttpError(403, 'You cannot assign that role');
  }
  if (b.username !== undefined && b.username !== target.username
    && db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(b.username, uid)) {
    throw new HttpError(409, 'Username is already taken');
  }
  if (willBan) requireReason(b.reason ?? b.banReason);
  if (suspending) requireReason(b.reason);
  assertActionBudget(actor, (willBan ? 1 : 0) + (suspending ? 1 : 0));

  // Profile fields that actually change, as audit-ready [old, new] pairs.
  const changes = {};
  const profileCol = { displayName: 'display_name', username: 'username', bio: 'bio' };
  const profileOld = { displayName: target.display_name, username: target.username, bio: target.bio };
  for (const key of Object.keys(profileCol)) {
    if (b[key] !== undefined && b[key] !== profileOld[key]) changes[key] = [profileOld[key], b[key]];
  }

  tx(() => {
    if (Object.keys(changes).length) {
      const keys = Object.keys(changes);
      db.prepare(`UPDATE users SET ${keys.map((k) => `${profileCol[k]} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => changes[k][1]), uid);
      audit(actor.id, 'user.edit', 'user', uid, { changes });
    }
    if (roleChange) {
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role, uid);
      audit(actor.id, 'user.role', 'user', uid, { from: target.role, to: b.role });
    }
    if (willBan) {
      const reason = b.banReason ?? b.reason ?? '';
      db.prepare('UPDATE users SET banned_at = ?, ban_reason = ?, token_version = token_version + 1 WHERE id = ?')
        .run(now(), reason, uid);
      audit(actor.id, 'user.ban', 'user', uid, { reason });
    } else if (willUnban) {
      db.prepare('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(uid);
      audit(actor.id, 'user.unban', 'user', uid, {});
    } else if (wasBanned && b.banReason !== undefined) {
      db.prepare('UPDATE users SET ban_reason = ? WHERE id = ?').run(b.banReason, uid);
    }
    if (b.suspendedUntil !== undefined) {
      db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(b.suspendedUntil, uid);
      audit(actor.id, b.suspendedUntil ? 'user.suspend' : 'user.unsuspend', 'user', uid,
        b.suspendedUntil ? { until: b.suspendedUntil, reason: b.reason ?? '' } : { until: b.suspendedUntil });
    }
    if (b.resetStrikes) {
      const open = db.prepare("SELECT * FROM moderation_flags WHERE user_id = ? AND status != 'dismissed'").all(uid);
      for (const f of open) dismissFlag(f, actor.id);
      db.prepare('UPDATE users SET strikes = 0 WHERE id = ?').run(uid);
      audit(actor.id, 'user.reset_strikes', 'user', uid, { dismissed: open.length });
    }
  });

  const io = ioOf(req);
  if (willBan && io) io.in('user:' + uid).disconnectSockets(true);
  if (roleChange) syncStaffRoom(io, uid);
  if (roleChange || Object.keys(changes).length) broadcastUserUpdated(io, uid);
  emitAccount(io, uid);
  if (willBan) notifyOwner(req, 'user.ban', 'user', uid, target.username);
  if (suspending) notifyOwner(req, 'user.suspend', 'user', uid, target.username);
  res.json(adminUser(userWithCount(uid)));
});

// POST /users/:id/themes {themeId, granted} -> {grantedThemes}. Owner/admin only; admins act on users below them
// (owner may also act on self). Only themes with an unlock requirement can be granted. Revoking the user's current theme resets it to Auto.
const themeGrantSchema = z.object({ themeId: z.string().max(32), granted: z.boolean() });
router.post('/users/:id/themes', validate(themeGrantSchema), (req, res) => {
  const uid = parseId(req.params.id);
  const actor = req.user;
  if (!isSiteAdmin(actor)) throw new HttpError(403, 'Admin only');
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) { if (!isOwner(actor)) throw new HttpError(403, 'You cannot act on this user'); } else assertCanActOn(actor, target);
  const { themeId, granted } = req.body;
  const theme = THEMES.find((t) => t.id === themeId);
  if (!theme) throw new HttpError(400, 'Unknown theme');
  if (!theme.req) throw new HttpError(400, 'That theme is free for everyone');
  const set = new Set(parseGranted(target.granted_themes));
  if (granted) set.add(themeId); else set.delete(themeId);
  const list = THEME_IDS.filter((id) => set.has(id));
  let reset = false;
  tx(() => {
    db.prepare('UPDATE users SET granted_themes = ? WHERE id = ?').run(list.length ? JSON.stringify(list) : null, uid);
    if (!granted && target.theme === themeId) { db.prepare('UPDATE users SET theme = NULL WHERE id = ?').run(uid); reset = true; }
    audit(actor.id, 'user.theme_grant', 'user', uid, { themeId, granted });
  });
  const io = ioOf(req);
  emitAccount(io, uid);
  if (reset) broadcastUserUpdated(io, uid);
  res.json({ grantedThemes: list });
});


// DELETE /users/:id {reason}. Owner only while safety_owner_only_delete is on (otherwise delete_users + hierarchy).
router.delete('/users/:id', requirePerm('delete_users'), validate(deleteUserSchema), (req, res) => {
  const uid = parseId(req.params.id);
  const actor = req.user;
  if (getSetting('safety_owner_only_delete') && !isOwner(actor)) throw new HttpError(403, 'Only the owner can delete accounts');
  if (uid === actor.id) throw new HttpError(400, 'You cannot delete your own account here');
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  assertCanActOn(actor, target, 'delete_users');
  const reason = req.body.reason ?? '';
  requireReason(reason);
  assertActionBudget(actor, 1);

  const memberOf = deleteUserCascade(uid);
  kickAccountPurge(); // ---- account purge ---- files + kept deletes, in chunks
  audit(actor.id, 'user.delete', 'user', uid, { username: target.username, reason });
  notifyOwner(req, 'user.delete', 'user', uid, target.username);

  const io = ioOf(req);
  if (io) {
    io.in('user:' + uid).disconnectSockets(true);
    for (const cid of memberOf) {
      const others = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(cid);
      for (const o of others) emitToUser(io, o.user_id, 'conversation:updated', serializeConversation(cid, o.user_id));
    }
  }
  res.status(204).end();
});

// POST /users/:id/reset-password (own password: use Settings, not here)
router.post('/users/:id/reset-password', requirePerm('reset_passwords'), validate(resetPasswordSchema), async (req, res) => {
  const uid = parseId(req.params.id);
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === req.user.id) throw new HttpError(400, 'Use Settings to change your own password');
  assertCanActOn(req.user, target, 'reset_passwords');
  const hash = await hashPassword(req.body.newPassword);
  tx(() => {
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(hash, uid);
    audit(req.user.id, 'user.reset_password', 'user', uid, {});
  });
  ioOf(req)?.in('user:' + uid).disconnectSockets(true);
  notifyOwner(req, 'user.reset_password', 'user', uid, target.username);
  res.status(204).end();
});


// POST /users/:id/logout-all: revokes every session of the user and drops their sockets.
router.post('/users/:id/logout-all', requirePerm('logout_users'), (req, res) => {
  const uid = parseId(req.params.id);
  if (uid === req.user.id) throw new HttpError(400, 'You cannot sign yourself out here');
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  assertCanActOn(req.user, target, 'logout_users');
  tx(() => {
    db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(uid);
    audit(req.user.id, 'user.logout_all', 'user', uid, {});
  });
  ioOf(req)?.in('user:' + uid).disconnectSockets(true);
  res.status(204).end();
});

// POST /owner/transfer {userId, password} -> owner only. The caller becomes admin, the target becomes owner.
router.post('/owner/transfer', requirePerm('transfer_ownership'), validate(transferSchema), async (req, res) => {
  const actor = req.user;
  if (!(await verifyPassword(req.body.password, actor.password_hash))) throw new HttpError(401, 'Password is incorrect');
  const target = userRow(req.body.userId);
  if (!target) throw new HttpError(404, 'User not found');
  if (target.id === actor.id) throw new HttpError(400, 'You already own this site');
  if (target.banned_at != null) throw new HttpError(400, 'This account is banned');
  tx(() => {
    db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(target.id);
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(actor.id);
    audit(actor.id, 'owner.transfer', 'user', target.id, { from: actor.id, to: target.id, username: target.username });
  });
  const io = ioOf(req);
  for (const id of [target.id, actor.id]) {
    syncStaffRoom(io, id);
    broadcastUserUpdated(io, id);
    emitAccount(io, id);
  }
  res.json({ owner: adminUser(userWithCount(target.id)), previousOwner: adminUser(userWithCount(actor.id)) });
});

// GET /users/:id/notes
router.get('/users/:id/notes', requirePerm('view_users'), (req, res) => {
  const uid = parseId(req.params.id);
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  // Staff notes on admins/mods/the owner stay hidden from those below them (canViewStaffInfo): an empty list, not an error.
  if (!canViewStaffInfo(req.user, target)) return res.json({ notes: [], staffInfoHidden: true });
  res.json({ notes: notesOf(uid) });
});

// POST /users/:id/notes {body, kind: 'note'|'warning'}. Plain notes need view_users, warnings need suspend_users.
// A warning is also pushed to the user as account:warning. Writing about someone else needs hierarchy.
router.post('/users/:id/notes', validate(noteSchema), (req, res) => {
  const uid = parseId(req.params.id);
  const { body, kind } = req.body;
  assertPerm(req.user, kind === 'warning' ? 'suspend_users' : 'view_users');
  const target = userRow(uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid !== req.user.id) assertCanActOn(req.user, target, kind === 'warning' ? 'suspend_users' : 'view_users');
  const at = now();
  const noteId = tx(() => {
    const id = Number(db.prepare('INSERT INTO user_notes (user_id, admin_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(uid, req.user.id, kind, body, at).lastInsertRowid);
    audit(req.user.id, kind === 'warning' ? 'user.warning' : 'user.note', 'user', uid, { noteId: id });
    return id;
  });
  if (kind === 'warning') emitToUser(ioOf(req), uid, 'account:warning', { body, at });
  res.status(201).json({ note: serializeNote(noteId) });
});

// DELETE /notes/:noteId (same permission and hierarchy as writing that note)
router.delete('/notes/:noteId', (req, res) => {
  const id = parseId(req.params.noteId);
  const row = db.prepare('SELECT * FROM user_notes WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Note not found');
  assertPerm(req.user, row.kind === 'warning' ? 'suspend_users' : 'view_users');
  if (row.user_id !== req.user.id) {
    const target = userRow(row.user_id);
    if (target) assertCanActOn(req.user, target, row.kind === 'warning' ? 'suspend_users' : 'view_users');
  }
  tx(() => {
    db.prepare('DELETE FROM user_notes WHERE id = ?').run(id);
    audit(req.user.id, 'user.note_delete', 'user', row.user_id, { noteId: id, kind: row.kind });
  });
  res.status(204).end();
});

// ---------- invites ----------

// GET /invites
router.get('/invites', requirePerm('manage_invites'), (_req, res) => {
  const rows = db.prepare('SELECT * FROM invites ORDER BY created_at DESC, code LIMIT 500').all();
  res.json({ invites: rows.map(serializeInvite) });
});

// POST /invites {maxUses?, expiresInHours?, note?} -> {invite}. Code: 10 url-safe random characters.
router.post('/invites', requirePerm('manage_invites'), validate(inviteSchema), (req, res) => {
  const b = req.body;
  const createdAt = now();
  const expiresAt = b.expiresInHours ? createdAt + b.expiresInHours * 3600e3 : null;
  const maxUses = b.maxUses ?? null;
  const row = tx(() => {
    for (let attempt = 0; ; attempt++) {
      const bytes = crypto.randomBytes(10);
      const code = [...bytes].map((x) => INVITE_ALPHABET[x & 63]).join(''); // 256 is a multiple of 64: no bias
      try {
        db.prepare(`INSERT INTO invites (code, created_by, note, max_uses, uses, expires_at, created_at)
          VALUES (?, ?, ?, ?, 0, ?, ?)`).run(code, req.user.id, b.note ?? '', maxUses, expiresAt, createdAt);
        audit(req.user.id, 'invite.create', 'invite', null, { code, maxUses, expiresAt });
        return db.prepare('SELECT * FROM invites WHERE code = ?').get(code);
      } catch (e) {
        if (attempt >= 4 || !/UNIQUE constraint failed|PRIMARY KEY/.test(e.message)) throw e;
      }
    }
  });
  res.status(201).json({ invite: serializeInvite(row) });
});

// DELETE /invites/:code
router.delete('/invites/:code', requirePerm('manage_invites'), (req, res) => {
  const code = String(req.params.code);
  const row = db.prepare('SELECT * FROM invites WHERE code = ?').get(code);
  if (!row) throw new HttpError(404, 'Invite not found');
  tx(() => {
    db.prepare('DELETE FROM invites WHERE code = ?').run(code);
    audit(req.user.id, 'invite.delete', 'invite', null, { code });
  });
  res.status(204).end();
});

// ---------- conversations ----------

// GET /conversations?q=&page=
router.get('/conversations', requirePerm('view_conversations'), (req, res) => {
  const { q, page } = parseQuery(conversationsQuery, req.query);
  const where = [];
  const params = [];
  if (q) {
    const like = likeTerm(q);
    where.push(`(c.name LIKE ? ${LIKE_ESCAPE} OR EXISTS (
      SELECT 1 FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = c.id AND (u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})))`);
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = count(`SELECT COUNT(*) AS n FROM conversations c ${whereSql}`, ...params);
  const rows = db.prepare(`SELECT c.id, c.type, c.name, c.created_at, c.updated_at,
      (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS member_count,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
      (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at
    FROM conversations c ${whereSql} ORDER BY c.updated_at DESC, c.id DESC LIMIT ? OFFSET ?`)
    .all(...params, PAGE_SIZE, offsetOf(page));
  const membersOf = db.prepare(`SELECT u.id, u.username, u.display_name FROM conversation_members cm
    JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? ORDER BY cm.joined_at, u.id`);
  res.json({
    conversations: rows.map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      memberCount: c.member_count,
      messageCount: c.message_count,
      lastMessageAt: c.last_message_at ?? null,
      members: membersOf.all(c.id).map((m) => ({ id: m.id, username: m.username, displayName: m.display_name })),
    })),
    total,
  });
});

// GET /conversations/:id/messages?before=&after=&around=&limit=&reason=
// Staff read any conversation, including hidden bodies. Each staff/conversation view is audited at most once an hour
// (per reason when one is given). With safety_transcript_reason on, ?reason= (>= 3 chars) is required and recorded.
// around=<msgId>: a window centred on that message (limit/2 newer, the rest older including the anchor).
// after=<msgId>: the next newer page (ascending), with hasNewer. before=<msgId>: the next older page.
router.get('/conversations/:id/messages', requirePerm('view_conversations'), (req, res) => {
  const convId = parseId(req.params.id);
  const conv = db.prepare('SELECT id, global_kind FROM conversations WHERE id = ?').get(convId);
  if (!conv || courtHidden(conv, req.user.role)) throw new HttpError(404, 'Conversation not found');
  const { before, after, around, limit, reason: rawReason } = parseQuery(messagesQuery, req.query);
  const reason = (rawReason ?? '').trim();
  if ((getSetting('safety_transcript_reason') || reason) && reason.length < 3) throw new HttpError(400, 'Please give a reason');

  const key = reason ? `${req.user.id}:${convId}:${reason}` : `${req.user.id}:${convId}`;
  const ts = now();
  if (ts - (viewLog.get(key) ?? 0) > VIEW_AUDIT_MS) {
    audit(req.user.id, 'view_conversation', 'conversation', convId, reason ? { reason } : {});
    viewLog.set(key, ts);
  }
  // Keep the throttle map bounded: forget views older than the throttle window.
  if (viewLog.size > 1000) {
    for (const [k, t] of viewLog) if (ts - t > VIEW_AUDIT_MS) viewLog.delete(k);
  }

  let rows;
  let hasMore;
  let hasNewer;
  if (around) {
    if (!db.prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?').get(around, convId)) {
      throw new HttpError(404, 'Message not found');
    }
    const newerLimit = Math.floor(limit / 2);
    const olderLimit = limit - newerLimit; // includes the anchor itself
    const older = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id <= ? ORDER BY id DESC LIMIT ?')
      .all(convId, around, olderLimit + 1);
    const newer = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
      .all(convId, around, newerLimit + 1);
    hasMore = older.length > olderLimit;
    hasNewer = newer.length > newerLimit;
    rows = [...older.slice(0, olderLimit).reverse(), ...newer.slice(0, newerLimit)];
  } else if (after) {
    const newer = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
      .all(convId, after, limit + 1);
    hasNewer = newer.length > limit;
    rows = newer.slice(0, limit);
    hasMore = !!db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id <= ? LIMIT 1').get(convId, after);
  } else {
    const fetched = before
      ? db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(convId, before, limit + 1)
      : db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(convId, limit + 1);
    hasMore = fetched.length > limit;
    rows = fetched.slice(0, limit).reverse();
    hasNewer = before
      ? !!db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id >= ? LIMIT 1').get(convId, before)
      : false;
  }
  const messages = rows.map((r) => serializeMessageRow(r, req.user));
  res.json({ messages, hasMore, hasNewer });
});

// ---------- messages ----------

// DELETE /messages/:id (soft delete). Counts toward the destructive budget when it actually deletes.
router.delete('/messages/:id', requirePerm('delete_messages'), (req, res) => {
  const mid = parseId(req.params.id);
  const row = msgRow(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  assertMessageReach(req.user, row.user_id, 'delete_messages');
  if (row.deleted_at == null) {
    assertActionBudget(req.user, 1);
    tx(() => {
      softDeleteMessage(mid, req.user.id);
      audit(req.user.id, 'message.delete', 'message', mid, { conversationId: row.conversation_id, authorId: row.user_id });
    });
    broadcastMessage(ioOf(req), row.conversation_id, mid);
    notifyOwner(req, 'message.delete', 'message', mid, `message #${mid}`);
  }
  res.status(204).end();
});

// DELETE /messages/:id/permanent: removes an already-deleted message row for good, plus the kept staff copy.
router.delete('/messages/:id/permanent', requirePerm('delete_messages'), (req, res) => {
  const mid = parseId(req.params.id);
  const row = msgRow(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at == null) throw new HttpError(409, 'Delete the message first');
  assertMessageReach(req.user, row.user_id, 'delete_messages');
  tx(() => {
    db.prepare('DELETE FROM deleted_messages WHERE message_id = ?').run(mid);
    db.prepare('DELETE FROM messages WHERE id = ?').run(mid);
    audit(req.user.id, 'message.purge', 'message', mid, { conversationId: row.conversation_id, authorId: row.user_id });
  });
  const io = ioOf(req);
  if (io) emitToConversation(io, row.conversation_id, 'message:removed', { conversationId: row.conversation_id, messageId: mid });
  res.status(204).end();
});

// POST /messages/:id/hide {hidden}
router.post('/messages/:id/hide', requirePerm('hide_messages'), validate(hideSchema), (req, res) => {
  const mid = parseId(req.params.id);
  const row = msgRow(mid);
  if (!row) throw new HttpError(404, 'Message not found');
  assertMessageReach(req.user, row.user_id, 'hide_messages');
  const hidden = req.body.hidden;
  tx(() => {
    db.prepare('UPDATE messages SET hidden_at = ? WHERE id = ?').run(hidden ? (row.hidden_at ?? now()) : null, mid);
    audit(req.user.id, hidden ? 'message.hide' : 'message.unhide', 'message', mid, { conversationId: row.conversation_id });
  });
  broadcastMessage(ioOf(req), row.conversation_id, mid);
  res.json({ message: serializeMessage(mid, req.user) });
});

// ---------- moderation flags ----------

// GET /flags?status=&page=
router.get('/flags', requirePerm('review_flags'), (req, res) => {
  const { status, source, severity, category, page } = parseQuery(flagsQuery, req.query);
  const where = [];
  const params = [];
  if (status !== 'all') { where.push('f.status = ?'); params.push(status); }
  if (source) { where.push('f.source = ?'); params.push(source); }
  if (severity) { where.push('f.severity = ?'); params.push(severity); }
  // categories is a JSON array of strings; match an element exactly.
  if (category) {
    where.push('EXISTS (SELECT 1 FROM json_each(f.categories) j WHERE j.value = ?)');
    params.push(category);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = count(`SELECT COUNT(*) AS n FROM moderation_flags f ${whereSql}`, ...params);
  const flags = db.prepare(`${flagSelect} ${whereSql} ORDER BY f.id DESC LIMIT ? OFFSET ?`)
    .all(...params, PAGE_SIZE, offsetOf(page)).map((r) => serializeFlag(r.id));
  res.json({ flags, total });
});

// POST /flags/:id/review {action: 'uphold'|'dismiss'|'reopen'} -> Flag
router.post('/flags/:id/review', requirePerm('review_flags'), validate(reviewSchema), (req, res) => {
  const id = parseId(req.params.id);
  const row = db.prepare('SELECT * FROM moderation_flags WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Flag not found');
  const { action } = req.body;
  if (action === 'dismiss') dismissable(req.user, [row]);
  else assertMessageReach(req.user, row.user_id, 'review_flags');
  tx(() => {
    if (action === 'uphold') upholdFlag(row, req.user.id);
    else if (action === 'dismiss') dismissFlag(row, req.user.id);
    else reopenFlag(row, req.user.id);
    audit(req.user.id, `flag.${action}`, 'flag', id, { messageId: row.message_id, userId: row.user_id, severity: row.severity });
  });
  const io = ioOf(req);
  const msg = row.message_id ? msgRow(row.message_id) : null;
  if (msg) broadcastMessage(io, msg.conversation_id, msg.id);
  emitAccount(io, row.user_id);
  if (isNameFlag(row)) broadcastUserUpdated(io, row.user_id);
  res.json(serializeFlag(id));
});

// POST /flags/bulk-review {ids (<=100), action: 'uphold'|'dismiss'} -> {flags}. All or nothing.
router.post('/flags/bulk-review', requirePerm('review_flags'), validate(bulkReviewSchema), (req, res) => {
  const ids = [...new Set(req.body.ids)];
  let rows = ids.map((id) => db.prepare('SELECT * FROM moderation_flags WHERE id = ?').get(id));
  const missing = ids.filter((_, i) => !rows[i]);
  if (missing.length) throw new HttpError(404, `Flag not found: ${missing.join(', ')}`);
  const { action } = req.body;
  if (action === 'dismiss') rows = dismissable(req.user, rows);
  else for (const row of rows) assertMessageReach(req.user, row.user_id, 'review_flags');
  tx(() => {
    for (const row of rows) {
      if (action === 'uphold') upholdFlag(row, req.user.id);
      else dismissFlag(row, req.user.id);
      audit(req.user.id, `flag.${action}`, 'flag', row.id, { messageId: row.message_id, userId: row.user_id, severity: row.severity, bulk: true });
    }
  });
  const io = ioOf(req);
  const touchedUsers = new Set();
  for (const row of rows) {
    const msg = row.message_id ? msgRow(row.message_id) : null;
    if (msg) broadcastMessage(io, msg.conversation_id, msg.id);
    touchedUsers.add(row.user_id);
  }
  for (const uid of touchedUsers) emitAccount(io, uid);
  for (const row of rows) if (isNameFlag(row)) broadcastUserUpdated(io, row.user_id);
  res.json({ flags: ids.map((id) => serializeFlag(id)) });
});

// ---------- settings ----------

// GET /settings: every staff role can read it (role_permissions and safety_* included).
router.get('/settings', (_req, res) => {
  res.json(getPublicSettings());
});

/** Keeps the owner-only keys out of admin/mod lists and fills in the lists that were not sent. */
function applyRolePermissionsPatch(body) {
  if (body.role_permissions !== undefined) body.role_permissions = mergeRolePermissions(body.role_permissions);
}

// PATCH /settings. Each changed key needs its permission (see permissions.permissionForSetting). The API keys are
// write-only: never returned or audited. registration_mode is applied after registration_open, so the explicit mode wins.
router.patch('/settings', requireSettingPerms, validate(settingsSchema), (req, res) => {
  const body = req.body;
  applyRolePermissionsPatch(body);
  const keys = Object.keys(body).sort((a, b) => (a === 'registration_mode') - (b === 'registration_mode'));
  const previousAnnouncement = getSetting('announcement');
  tx(() => {
    for (const k of keys) setSetting(k, body[k]);
    // Audit lists changed keys; values are included only for non-secret settings (no announcement text, no blocklist body).
    const values = {};
    for (const k of keys) {
      if (SECRET_SETTINGS.has(k) || k === 'announcement') continue;
      if (k === 'blocklist') values.blocklist = { count: body.blocklist.length };
      else values[k] = body[k];
    }
    audit(req.user.id, 'settings.update', 'settings', null, {
      changed: keys,
      ...(Object.keys(values).length ? { values } : {}),
    });
  });
  if (keys.includes('role_permissions')) syncStaffRooms(ioOf(req));
  else if (keys.includes('spectating_enabled')) resyncSpectators(ioOf(req)); // ---- spectate ---- (syncStaffRooms re-checks them too)
  if (keys.includes('voice_retention_hours')) sweepVoiceRetention(ioOf(req)); // ---- media ----
  if (keys.includes('announcement') && body.announcement !== previousAnnouncement) {
    ioOf(req)?.emit('announcement', { text: body.announcement });
  }
  // A new AI key / provider change may unblock the moderation backlog: run it now instead of waiting for a reset.
  if (keys.some((k) => permissionForSetting(k) === 'manage_ai')) wakeModeration();
  res.json(getPublicSettings());
});

// POST /blocklist/test {text} -> {matches: [{id, pattern, action, severity}]}. Nothing is written.
router.post('/blocklist/test', requirePerm('manage_blocklist'), validate(blocklistTestSchema), (req, res) => {
  const matches = matchBlocklist(req.body.text, blocklistEntries()) ?? [];
  res.json({
    matches: matches.map((m) => ({ id: m.id, pattern: m.pattern, action: m.action, severity: m.severity })),
  });
});

// POST /settings/test -> { ok, model, error?, latencyMs }
router.post('/settings/test', requirePerm('manage_ai'), async (req, res) => {
  const m = await mod().catch(() => null);
  if (typeof m?.testConnection !== 'function') throw new HttpError(503, 'Moderation is not available');
  const provider = ['openrouter', 'gemini', 'groq', 'cerebras', 'mistral'].includes(req.body?.provider) ? req.body.provider : undefined;
  res.json(await m.testConnection(provider));
});

// GET /moderation/status -> provider quotas/cooldowns + backlog of messages waiting to be scanned
router.get('/moderation/status', requirePerm('view_dashboard'), async (_req, res) => {
  const m = await mod().catch(() => null);
  if (typeof m?.moderationStatus !== 'function') throw new HttpError(503, 'Moderation is not available');
  res.json(m.moderationStatus());
});

// ---------- announcements ----------

// POST /broadcast {text} - sets the announcement banner and pushes it to everyone.
router.post('/broadcast', requirePerm('broadcast'), validate(broadcastSchema), (req, res) => {
  const text = req.body.text;
  tx(() => {
    setSetting('announcement', text);
    audit(req.user.id, 'broadcast', 'settings', null, { text });
  });
  ioOf(req)?.emit('announcement', { text });
  res.json({ announcement: text });
});

// ---------- audit ----------

// GET /audit?action=&adminId=&from=&to=&page=&format=csv  (format=csv also needs export_data)
// from and to are both inclusive on created_at (epoch ms, or any Date.parse-able string). format=csv exports all matches.
router.get('/audit', requirePerm('view_audit'), (req, res) => {
  const q = parseQuery(auditQuery, req.query);
  if (q.format === 'csv') assertPerm(req.user, 'export_data');
  const from = parseTime(q.from, 'from');
  const to = parseTime(q.to, 'to');
  const where = [];
  const params = [];
  if (q.action) { where.push('a.action = ?'); params.push(q.action); }
  if (q.adminId) { where.push('a.admin_id = ?'); params.push(q.adminId); }
  if (from !== undefined) { where.push('a.created_at >= ?'); params.push(from); }
  if (to !== undefined) { where.push('a.created_at <= ?'); params.push(to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const label = makeLabeler();

  if (q.format === 'csv') {
    const rows = db.prepare(`SELECT a.*, u.display_name AS admin_name FROM audit_log a
      LEFT JOIN users u ON u.id = a.admin_id ${whereSql} ORDER BY a.id DESC LIMIT ?`).all(...params, EXPORT_CAP);
    audit(req.user.id, 'audit.export', null, null, { count: rows.length });
    return sendCsv(res, `audit-${dateStamp()}.csv`,
      ['id', 'createdAt', 'adminId', 'adminName', 'action', 'targetType', 'targetId', 'targetLabel', 'details'],
      rows.map((r) => {
        const e = serializeAuditRow(r, label);
        return [e.id, new Date(e.createdAt).toISOString(), e.admin?.id ?? '', e.admin?.displayName ?? '', e.action,
          e.targetType ?? '', e.targetId ?? '', e.target?.label ?? '', JSON.stringify(e.details)];
      }));
  }

  const total = count(`SELECT COUNT(*) AS n FROM audit_log a ${whereSql}`, ...params);
  const rows = db.prepare(`SELECT a.*, u.display_name AS admin_name FROM audit_log a
    LEFT JOIN users u ON u.id = a.admin_id ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`)
    .all(...params, PAGE_SIZE, offsetOf(q.page));
  res.json({
    entries: rows.map((r) => serializeAuditRow(r, label)),
    total,
  });
});

export default router;
