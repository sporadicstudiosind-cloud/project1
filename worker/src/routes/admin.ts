import { earnedBadges } from '../themes';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env, UserRow } from '../env';
import { all, batch, courtHidden, first, now, run, stmt, overReadBudget, STATS_PAUSED } from '../db';
import { body, query, idParam, HttpError, later, need, requirePerm, requireAuth, requireStaff, online, type Ctx } from '../http';
import { approvalGate } from '../approvals';
import { hub, disconnectUser, emitConversationRefresh, emitToConversation, emitToUser, emitToUsers, conversationMemberIds } from '../hub';
import { hashPassword, verifyPassword } from '../security';
import {
  recomputeStrikes, serializeFlags, moderationStatus, testConnection, moderationStats, emitMessages, strikesStmt,
} from '../moderation';
import { toPublicUser, toMe, serializeMessages, serializeMessageRow, perMemberConversations } from '../serialize';
import {
  getSetting, getAllSettings, getPublicSettings, audit, announcementWindowOpen, permissionsFor, rolePermissionsOf,
  type BlocklistEntry, type Settings, invalidateSettings } from '../settings';
import { matchBlocklist, isSafeRegex } from '../blocklist';
import {
  canDismissFlag,
  ALL_KEYS, OWNER_ONLY, ROLES, canActOn, isSiteAdmin, assignableRoles, effectivePermissions, isKnownPermission, normalizeRolePermissions, rankOf,
  canViewStaffInfo,
  loansOf,
} from '../permissions';
import { crCol } from '../custom-roles';
import customRoleRoutes from './custom-roles';
import nameHoldRoutes from './name-holds'; // ---- name holds ----
import queueRoutes from './admin-queue'; // ---- mod queue ----
import { NAME_FLAG_MODEL, isNameFlag, pushUsers } from '../name-holds';
import { usernameSchema } from '../validation';
import { THEMES, THEME_IDS, parseGranted } from '../themes';
import analyticsRoutes from './analytics';
import systemRoutes from './system';
import { holdAccountStatements } from '../account-holds';
import { retainStatement } from '../deleted-messages'; // ---- deleted retention ----
import { deviceSummary, applyDeviceAction } from '../devices';
import { deviceBanInfo, banUserDevices, unbanUserDevices, sharesDevice } from '../devices'; // ---- device ban ----

// Port of server/src/routes/admin.js. Mounted at /api/admin by index.ts. Every route requires an authenticated staff
// user (owner, admin or mod) and its permission (docs/SPEC-v4.md "Endpoint -> permission"); handlers that touch
// several fields check each one with need(). D1 has no interactive transactions, so each write group is one atomic
// `batch`. Bulk operations use one statement over a json_each() list, never one statement per row. Presence comes
// from the hub snapshot. Realtime fan-out runs after the response (later()).

import { cached, messageCounts } from '../kv-cache';
const r = new Hono<AppEnv>();
// Storage + system status (admin and owner only, its own 403 'Admins only' for everyone else): /api/admin/system/*
r.route('/system', systemRoutes);
r.use('*', requireAuth, requireStaff, approvalGate);
// Owner-only safety analytics (its own 403 for everyone else): /api/admin/analytics/*
r.route('/analytics', analyticsRoutes);
// Custom roles: /api/admin/custom-roles* and /api/admin/users/:id/custom-roles*
r.route('/', customRoleRoutes);
// Name holds + name locks: /api/admin/name-holds*, /api/admin/users/:id/name-hold/*, /api/admin/users/:id/name-lock
r.route('/', nameHoldRoutes);
// Unified mod queue: /api/admin/queue, /api/admin/queue/count
r.route('/', queueRoutes);

const PAGE_SIZE = 50;
const CSV_MAX = 5000;          // CSV exports are capped so one request stays inside the free-plan CPU budget
const DAY = 86400e3;
const HOUR = 3600e3;
// Throttle for the view_conversation audit: one entry per admin, conversation and reason per hour (per isolate).
const VIEW_AUDIT_MS = 60 * 60 * 1000;
const viewLog = new Map<string, number>();
const SECRET_SETTINGS = new Set(['openrouter_api_key', 'gemini_api_key', 'groq_api_key', 'cerebras_api_key', 'mistral_api_key', 'github_api_key', 'custom_api_key', 'klipy_api_key', 'cf_analytics_token']);
const PROVIDERS = ['workers_ai', 'openrouter', 'gemini', 'groq', 'cerebras', 'mistral', 'github', 'custom'] as const;
/** Audit actions that count toward safety_destructive_per_hour and trigger staff:action to the owner. */
const DESTRUCTIVE = ['user.ban', 'user.suspend', 'user.delete', 'message.delete'] as const;
/** Settings keys guarded by manage_ai (the rest of the moderation keys use manage_settings). */
const AI_KEYS = new Set([
  'moderation_enabled', 'name_ai_check', 'moderation_model', 'moderation_provider', 'moderation_fallback', 'moderation_mode',
  'moderation_batch_size', 'moderation_batch_wait_seconds', 'openrouter_api_key', 'openrouter_zero_retention',
  'openrouter_daily_limit', 'gemini_api_key', 'gemini_model', 'gemini_daily_limit', 'workers_ai_model', 'workers_ai_daily_limit', 'groq_api_key', 'groq_model', 'groq_daily_limit', 'cerebras_api_key', 'cerebras_model', 'cerebras_daily_limit', 'mistral_api_key', 'mistral_model', 'mistral_daily_limit', 'github_api_key', 'github_model', 'github_daily_limit', 'custom_api_key', 'custom_base_url', 'custom_model', 'custom_daily_limit', 'klipy_api_key', 'gifs_enabled',
  'image_ai_scan', 'image_ai_model', 'image_ai_autohide', 'image_ai_autohide_confidence', 'image_ai_daily_limit', // ---- image scan ----
]);

// ---------- helpers ----------

const offsetOf = (page: number) => (page - 1) * PAGE_SIZE;
// Escape LIKE wildcards so user input is matched literally.
const likeTerm = (s: string) => `%${s.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
const LIKE_ESCAPE = "ESCAPE '\\'";
const utcDayStart = (t: number) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const utcDate = (t: number) => new Date(t).toISOString().slice(0, 10);
const today = () => utcDate(Date.now());
const iso = (ms: number | null | undefined) => (ms == null ? '' : new Date(ms).toISOString());

function parseJson(text: string, fallback: unknown) {
  try { return JSON.parse(text); } catch { return fallback; }
}

// Query-string helpers: an empty parameter (`?adminId=`) counts as absent.
const emptyToUndef = (v: unknown) => (v === '' || v === null ? undefined : v);
const optPositiveInt = z.preprocess(emptyToUndef, z.coerce.number().int().positive().optional());
const optTime = z.preprocess((v) => {
  if (v === '' || v === null || v === undefined) return undefined;
  const s = String(v);
  return /^\d+$/.test(s) ? Number(s) : Date.parse(s); // epoch ms, or any Date-parsable string
}, z.number().int().nonnegative().optional());
const daysField = (def: number, max: number) => z.coerce.number().int().min(1).max(max).default(def);

// User rows here carry their custom roles (crCol): hierarchy checks, permissions and badges read them.
const userRow = (db: D1Database, id: number) => first<UserRow>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id);
const msgRow = (db: D1Database, id: number) => first<any>(db, 'SELECT * FROM messages WHERE id = ?', id);
// The message count scans that user's messages, so it is cached for an hour.
const userWithCount = async (db: D1Database, id: number) => {
  const [u, n] = await Promise.all([
    first<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id),
    cached(db, `mc:${id}`, 60 * 60_000, async () =>
      (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND kind = 'user'", id))?.n ?? 0),
  ]);
  return u && { ...u, message_count: n };
};

/** AdminUser: the public user plus moderation/account fields. */
function adminUser(u: any, on: Set<number>) {
  return {
    ...toPublicUser(u, on, { reveal: true }), // staff see a name-held account's real name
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
    aiExempt: !!u.ai_exempt,
    frozenAt: u.powers_frozen_at ?? null, loans: loansOf(u),
  };
}

// Flags joined with their message so serializeFlags can report messageHidden without another query.
const flagSelect = `SELECT f.*, m.hidden_at AS msg_hidden_at
  FROM moderation_flags f LEFT JOIN messages m ON m.id = f.message_id`;

// A flag still keeps a message hidden if it is an open/upheld AI or admin flag, or an upheld user report.
const BLOCKING = `((f.source IN ('ai','admin') AND f.status IN ('open','upheld')) OR (f.source = 'report' AND f.status = 'upheld'))`;
// Un-hide condition used in UPDATE messages ... WHERE <id clause> AND NO_BLOCKING (same rule as Node's unhideIfClear).
const NO_BLOCKING = `NOT EXISTS (SELECT 1 FROM moderation_flags f WHERE f.message_id = messages.id AND ${BLOCKING})`;
const UNHIDE_SET = `hidden_at = NULL, moderation_status = CASE WHEN moderation_status = 'flagged' THEN 'clean' ELSE moderation_status END`;

/** Same row as server audit(); built as a statement so it can ride in a batch with the change it records. */
const auditStmt = (env: Env, adminId: number | null, action: string, targetType: string | null = null,
  targetId: number | null = null, details: unknown = {}) =>
  stmt(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    adminId, action, targetType, targetId, JSON.stringify(details), now());

/** Sends the non-admin view of a message to its conversation (after a delete/hide). */
async function broadcastMessage(env: Env, on: Set<number>, conversationId: number, messageId: number) {
  const row = await msgRow(env.DB, messageId);
  if (row) await emitToConversation(env, conversationId, 'message:updated', await serializeMessageRow(env, row, null, on));
}

// ---- guardrails ------------------------------------------------------------------------------------------------

/**
 * Hierarchy for a user-targeting action with `perm`: base-role powers need a strictly higher rank; powers held only
 * through custom roles reach plain users below the actor's highest custom role. Both rows need custom_roles_json
 * (userRow selects it). Self-actions are checked by each route.
 */
function actOnOrThrow(c: Ctx, actor: UserRow, target: UserRow, perm?: string) {
  if (!canActOn(actor, target, perm, c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this account');
}

/**
 * Message actions (delete/hide/flag review) follow the same hierarchy as account actions: the author must rank below the
 * actor (admins cannot touch each other's or the owner's messages). Your own messages are fine, but nobody except the
 * owner reviews a report about themselves. Messages of removed accounts stay reachable. One query.
 */
async function assertMessageReach(c: Ctx, authorIds: (number | null | undefined)[], perm: string) {
  const actor = c.get('user');
  if (actor.role === 'owner') return;
  if (perm === 'review_flags' && authorIds.includes(actor.id)) throw new HttpError(403, 'Someone above you reviews reports about you');
  const ids = [...new Set(authorIds.filter((x): x is number => x != null && x !== actor.id))];
  if (!ids.length) return;
  const authors = await all<any>(c.env.DB, `SELECT u.id, u.role, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
  if (authors.some((a) => !canActOn(actor, a, perm, c.get('basePerms')))) throw new HttpError(403, 'You cannot act on this account');
}

/** Which of these flags the actor may dismiss (canDismissFlag); 403 when none. Only open flags get the lighter rule. */
async function dismissable<T extends { user_id: number; source: string; status: string }>(c: Ctx, flags: T[]): Promise<T[]> {
  const actor = c.get('user');
  if (actor.role === 'owner') return flags;
  const authors = new Map((await all<any>(c.env.DB, `SELECT u.id, u.role, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify([...new Set(flags.map((f) => f.user_id))]))).map((u) => [u.id, u]));
  const base = c.get('basePerms');
  const verdict = flags.map((f) => {
    const a = authors.get(f.user_id);
    if (!a) return 'ok';
    if (f.status === 'open' ? canDismissFlag(actor, a, f.source === 'report', base) : canActOn(actor, a, 'review_flags', base)) return 'ok';
    return a.id === actor.id && actor.role === 'admin' && f.source === 'report' ? 'own-report' : 'no';
  });
  if (verdict.includes('no')) throw new HttpError(403, 'You cannot act on this account');
  const out = flags.filter((_, i) => verdict[i] === 'ok'); // reports about yourself are left for someone else
  if (!out.length) throw new HttpError(403, 'Another admin or the owner has to clear a report about you');
  return out;
}

/** safety_require_reason: ban, suspend and delete need a reason of at least 3 characters. */
function requireReason(s: Settings, reason: string) {
  if (s.safety_require_reason && reason.trim().length < 3) throw new HttpError(400, 'Please give a reason');
}

/**
 * safety_destructive_per_hour: one COUNT over the actor's audit rows of the last hour (each user in a bulk op is one
 * row). Exceeding the limit with `n` more actions is a 429. The owner is exempt; 0 means unlimited.
 */
async function assertWithinLimit(env: Env, s: Settings, actor: UserRow, n: number) {
  const limit = Number(s.safety_destructive_per_hour) || 0;
  if (limit <= 0 || n <= 0 || actor.role === 'owner') return;
  const t = now();
  const row = await first<{ n: number; oldest: number | null }>(env.DB,
    `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM audit_log
      WHERE admin_id = ? AND created_at > ? AND action IN ('user.ban', 'user.suspend', 'user.delete', 'message.delete')`,
    actor.id, t - HOUR);
  if (Number(row?.n ?? 0) + n > limit) {
    const retryAfter = Math.max(1, Math.ceil(((row?.oldest ?? t) + HOUR - t) / 1000));
    throw new HttpError(429, `Action limit reached: ${limit} per hour. Try again later or ask the owner to raise it.`, { retryAfter });
  }
}

/** safety_notify_owner: after the response, tell the owner about a destructive action by someone else. */
function notifyOwner(c: Ctx, s: Settings, actor: UserRow, action: string,
  target: { type: string; id: number | null; label: string }, count?: number) {
  if (!s.safety_notify_owner || actor.role === 'owner') return;
  const env = c.env;
  const at = now();
  later(c, (async () => {
    const owner = await first<{ id: number }>(env.DB, "SELECT id FROM users WHERE role = 'owner' LIMIT 1");
    if (!owner) return;
    await emitToUser(env, owner.id, 'staff:action', {
      admin: { id: actor.id, displayName: actor.display_name }, action, target, at,
      ...(count != null ? { count } : {}),
    });
  })());
}

/** Which permission guards one settings key. PATCH /settings checks every key it receives. */
function keyPermission(k: string): string {
  if (k.startsWith('safety_') || k === 'edit_history_visibility' || k === 'spectating_enabled' || k === 'deleted_retention_days') return 'manage_safety'; // ---- chatfx / spectate ----
  if (k === 'role_permissions') return 'manage_permissions';
  if (AI_KEYS.has(k)) return 'manage_ai';
  if (k === 'announcement' || k === 'announcement_starts_at' || k === 'announcement_ends_at') return 'broadcast';
  if (k === 'registration_open' || k === 'registration_mode') return 'manage_invites';
  if (k === 'blocklist' || k === 'severe_filter' || k === 'spam_dupe_filter') return 'manage_blocklist';
  if (k === 'voice_retention_hours') return 'delete_messages'; // ---- media ----
  return 'manage_settings';
}

// CSV: RFC 4180 quoting, plus a leading apostrophe on text that spreadsheets would read as a formula.
function csvCell(v: unknown) {
  if (v == null) return '';
  let s = typeof v === 'string' ? v : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvText = (header: string[], rows: unknown[][]) =>
  [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
const csvDownload = (c: Ctx, text: string, filename: string) => c.body(text, 200, {
  'content-type': 'text/csv; charset=utf-8',
  'content-disposition': `attachment; filename="${filename}"`,
  'cache-control': 'no-store',
});

// ---------- schemas ----------

const pageField = z.coerce.number().int().min(1).default(1);
const formatField = z.enum(['json', 'csv']).default('json');
const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'banned', 'suspended', 'flagged', 'admins', 'staff', 'name_held', 'name_locked']).default('all'),
  page: pageField,
  format: formatField,
});
const flagsQuery = z.object({
  status: z.enum(['open', 'upheld', 'dismissed', 'all']).default('open'),
  page: pageField,
  source: z.preprocess(emptyToUndef, z.enum(['ai', 'report', 'admin']).optional()),
  severity: z.preprocess(emptyToUndef, z.enum(['low', 'medium', 'high']).optional()),
  category: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
});
const conversationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: pageField,
});
const messagesQuery = z.object({
  before: optPositiveInt,
  after: optPositiveInt,
  around: optPositiveInt,
  limit: z.coerce.number().int().min(1).max(100).default(50),
  // Required when safety_transcript_reason is on; recorded in the view_conversation audit entry.
  reason: z.preprocess(emptyToUndef, z.string().trim().max(200).optional()),
});
const auditQuery = z.object({
  page: pageField,
  action: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
  adminId: optPositiveInt,
  from: optTime,
  to: optTime,
  format: formatField,
});

const patchUserSchema = z.strictObject({
  role: z.enum(['user', 'admin', 'mod', 'trial']).optional(),
  banned: z.boolean().optional(),
  banReason: z.string().trim().max(500).nullable().optional(),
  reason: z.string().trim().max(500).optional(), // the reason for a ban or suspension (banReason also works for bans)
  suspendedUntil: z.number().int().positive().nullable().optional(),
  resetStrikes: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
  username: usernameSchema.optional(),
  bio: z.string().max(4000).refine((s) => s.trim().split(/\s+/).filter(Boolean).length <= 500, 'Bio can be at most 500 words').optional(),
});
const deleteUserSchema = z.strictObject({ reason: z.string().trim().max(500).optional() });
const resetPasswordSchema = z.strictObject({ newPassword: z.string().min(8).max(128) });
const reviewSchema = z.strictObject({ action: z.enum(['uphold', 'dismiss', 'reopen']) });
const bulkReviewSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(['uphold', 'dismiss']),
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
const blocklistTestSchema = z.strictObject({ text: z.string().max(5000) });
const broadcastSchema = z.strictObject({ text: z.string().trim().min(1).max(500) });
const transferSchema = z.strictObject({
  userId: z.number().int().positive(),
  password: z.string().min(1).max(128),
});

// Regex entries must compile, be at most 200 characters and avoid nested quantifiers (isSafeRegex, shared with the matcher).
const blocklistEntry = z.strictObject({
  id: z.union([z.string().trim().min(1).max(64), z.number().int()]),
  pattern: z.string().trim().min(1).max(200),
  isRegex: z.boolean(),
  action: z.enum(['flag', 'block']),
  severity: z.enum(['low', 'medium', 'high']),
}).refine((e) => !e.isRegex || isSafeRegex(e.pattern), {
  message: 'invalid regular expression (max 200 characters, no nested quantifiers)',
  path: ['pattern'],
});
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color').or(z.literal(''));

// role_permissions: admin and mod lists. Owner-only keys are accepted and ignored; unknown keys are a 400.
const rolePermissionsInput = z.strictObject({
  admin: z.array(z.string().max(64)).max(60).optional(),
  mod: z.array(z.string().max(64)).max(60).optional(),
  trial: z.array(z.string().max(64)).max(60).optional(),
}).superRefine((v, ctx) => {
  for (const role of ['admin', 'mod', 'trial'] as const) {
    for (const k of v[role] ?? []) {
      if (!isKnownPermission(k)) ctx.addIssue({ code: 'custom', path: [role], message: `Unknown permission: ${k}` });
    }
  }
});

const settingsSchema = z.strictObject({
  moderation_enabled: z.boolean().optional(),
  name_ai_check: z.boolean().optional(),
  openrouter_api_key: z.string().trim().max(2000).optional(), // write-only
  moderation_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  moderation_mode: z.enum(['async', 'block']).optional(),
  hide_flagged: z.boolean().optional(),
  strike_threshold: z.number().int().min(0).max(100).optional(),
  suspension_hours: z.number().int().min(1).max(8760).optional(),
  ban_threshold: z.number().int().min(0).max(100).optional(),
  announcement: z.string().trim().max(500).optional(),
  announcement_starts_at: z.number().int().nonnegative().nullable().optional(),
  announcement_ends_at: z.number().int().nonnegative().nullable().optional(),
  registration_open: z.boolean().optional(),
  registration_mode: z.enum(['open', 'invite', 'closed']).optional(),
  moderation_provider: z.enum(['workers_ai', 'openrouter', 'gemini', 'groq', 'cerebras', 'mistral', 'github', 'custom']).optional(),
  moderation_fallback: z.boolean().optional(),
  gemini_api_key: z.string().trim().max(2000).optional(), // write-only; several keys allowed (comma/newline separated)
  klipy_api_key: z.string().trim().max(200).optional(), // write-only
  cf_analytics_token: z.string().trim().max(200).optional(), // write-only
  gifs_enabled: z.boolean().optional(),
  gemini_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  workers_ai_model: z.string().trim().min(1).max(120).regex(/^[@\w.\-/:]+$/, 'invalid model id').optional(),
  workers_ai_daily_limit: z.number().int().min(0).max(1000000).optional(),
  openrouter_daily_limit: z.number().int().min(0).max(1000000).optional(),
  gemini_daily_limit: z.number().int().min(0).max(1000000).optional(),
  openrouter_zero_retention: z.boolean().optional(),
  groq_api_key: z.string().trim().max(2000).optional(), // write-only
  groq_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  groq_daily_limit: z.number().int().min(0).max(1000000).optional(),
  cerebras_api_key: z.string().trim().max(2000).optional(), // write-only
  cerebras_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  cerebras_daily_limit: z.number().int().min(0).max(1000000).optional(),
  mistral_api_key: z.string().trim().max(2000).optional(), // write-only
  mistral_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  mistral_daily_limit: z.number().int().min(0).max(1000000).optional(),
  github_api_key: z.string().trim().max(2000).optional(), // write-only
  github_model: z.string().trim().min(1).max(120).regex(/^[\w.\-/:]+$/, 'invalid model id').optional(),
  github_daily_limit: z.number().int().min(0).max(1000000).optional(),
  custom_api_key: z.string().trim().max(2000).optional(), // write-only
  custom_base_url: z.union([z.literal(''), z.string().trim().max(300).regex(/^https:\/\/[^\s]+$/, 'must be an https URL')]).optional(),
  custom_model: z.union([z.literal(''), z.string().trim().max(120).regex(/^[\w.\-/:@]+$/, 'invalid model id')]).optional(),
  custom_daily_limit: z.number().int().min(0).max(1000000).optional(),
  moderation_batch_size: z.number().int().min(1).max(25).optional(),
  moderation_batch_wait_seconds: z.number().int().min(0).max(300).optional(),
  blocklist: z.array(blocklistEntry).max(200).optional(),
  maintenance_mode: z.boolean().optional(),
  owner_override: z.boolean().optional(),
  chats_frozen: z.boolean().optional(),
  dms_locked: z.boolean().optional(),
  maintenance_message: z.string().trim().max(300).optional(),
  app_name: z.string().trim().min(1).max(40).optional(),
  accent_color: hexColor.optional(),
  welcome_message: z.string().trim().max(500).optional(),
  // ---- v4 ----
  role_permissions: rolePermissionsInput.optional(),       // owner only
  safety_require_reason: z.boolean().optional(),           // owner only
  safety_destructive_per_hour: z.number().int().min(0).max(1000).optional(), // owner only
  safety_owner_only_delete: z.boolean().optional(),        // owner only
  safety_transcript_reason: z.boolean().optional(),        // owner only
  deleted_retention_days: z.number().int().min(0).max(30).optional(), // ---- deleted retention ---- owner only (manage_safety)
  spectating_enabled: z.boolean().optional(),              // ---- spectate ---- owner only (manage_safety)
  safety_notify_owner: z.boolean().optional(),             // owner only
  allow_username_change: z.boolean().optional(),
  edit_history_visibility: z.enum(['everyone', 'staff', 'off']).optional(), // ---- chatfx ---- owner only
  severe_filter: z.boolean().optional(),
  chat_send_limit: z.boolean().optional(),
  spam_dupe_filter: z.boolean().optional(), // ---- algo ---- near-duplicate (SimHash) send filter
  default_theme: z.enum(THEME_IDS as [string, ...string[]]).optional(),
  themes_unlock_all: z.boolean().optional(),
  voice_retention_hours: z.number().int().min(0).max(8760).optional(), // ---- media ----
  // ---- image scan ---- (manage_ai)
  image_ai_scan: z.boolean().optional(),
  image_ai_model: z.string().trim().min(1).max(120).regex(/^[@\w.\-/:]+$/, 'invalid model id').optional(),
  image_ai_autohide: z.boolean().optional(),
  image_ai_autohide_confidence: z.number().min(0.5).max(1).optional(),
  image_ai_daily_limit: z.number().int().min(0).max(100000).optional(),
});

// ---------- kill switches ----------
// POST /kill/logout-all (owner only): signs every non-owner account out everywhere (bumps token_version).
r.post('/kill/logout-all', async (c) => {
  const user = c.get('user');
  if (user.role !== 'owner') throw new HttpError(403, 'Owner only');
  const res = await run(c.env.DB, "UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE role != 'owner'");
  await audit(c.env, user.id, 'site.logout_all', 'site', null, { accounts: res.changes ?? 0 });
  return c.json({ accounts: res.changes ?? 0 });
});

// ---------- stats ----------

// GET /stats. "Today" is UTC midnight (Workers have no local timezone).
r.get('/stats', requirePerm('view_dashboard'), async (c) => {
  const db = c.env.DB;
  const startOfToday = utcDayStart(Date.now());
  const [s, on] = await Promise.all([
    cached(db, 'admin:stats', 15 * 60_000, () => first<Record<string, number>>(db, `SELECT
        (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL) AS users,
        (SELECT COUNT(*) FROM users WHERE banned_at IS NOT NULL AND deleted_at IS NULL) AS bannedUsers,
        (SELECT COUNT(*) FROM users WHERE suspended_until > ?) AS suspendedUsers,
        (SELECT COUNT(*) FROM conversations) AS conversations,
        (SELECT COUNT(*) FROM messages) AS messages,
        (SELECT COUNT(*) FROM messages WHERE created_at >= ?) AS messagesToday,
        (SELECT COUNT(*) FROM moderation_flags WHERE status = 'open') AS openFlags,
        (SELECT COUNT(*) FROM moderation_flags WHERE created_at >= ?) AS flagsToday`,
      now(), startOfToday, startOfToday)),
    online(c),
  ]);
  const n = (k: string) => Number(s?.[k] ?? 0);
  const body = {
    users: n('users'),
    bannedUsers: n('bannedUsers'),
    suspendedUsers: n('suspendedUsers'),
    conversations: n('conversations'),
    messages: n('messages'),
    messagesToday: n('messagesToday'),
    openFlags: n('openFlags'),
    flagsToday: n('flagsToday'),
    onlineUsers: on.size,
  };
  return c.json(body);
});

// GET /stats/activity?days=14 -> one row per UTC day, oldest first. Three GROUP BY queries, no per-day loop.
r.get('/stats/activity', requirePerm('view_dashboard'), async (c) => {
  const db = c.env.DB;
  const { days } = query(c, z.object({ days: daysField(14, 365) }));
  return c.json(await cached(db, `admin:activity:${days}:${utcDayStart(Date.now())}`, 60 * 60_000, async () => {
  const start = utcDayStart(Date.now()) - (days - 1) * DAY;
  const dayOf = "strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')";
  const [msgs, signups, flags] = await Promise.all([
    all<any>(db, `SELECT ${dayOf} AS d, COUNT(*) AS messages, COUNT(DISTINCT user_id) AS activeUsers
      FROM messages WHERE created_at >= ? GROUP BY d`, start),
    all<any>(db, `SELECT ${dayOf} AS d, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY d`, start),
    all<any>(db, `SELECT ${dayOf} AS d, COUNT(*) AS n FROM moderation_flags WHERE created_at >= ? GROUP BY d`, start),
  ]);
  const msgBy = new Map(msgs.map((x) => [x.d, x]));
  const signBy = new Map(signups.map((x) => [x.d, x]));
  const flagBy = new Map(flags.map((x) => [x.d, x]));
  const out: { date: string; messages: number; signups: number; flags: number; activeUsers: number }[] = [];
  for (let i = 0; i < days; i++) {
    const date = utcDate(start + i * DAY);
    const m = msgBy.get(date);
    out.push({
      date,
      messages: Number(m?.messages ?? 0),
      signups: Number(signBy.get(date)?.n ?? 0),
      flags: Number(flagBy.get(date)?.n ?? 0),
      activeUsers: Number(m?.activeUsers ?? 0),
    });
  }
  return { days: out };
  }));
});

// ---------- roles ----------

// GET /roles -> {roles:[{role, rank, count}], permissions:{admin, mod}, allKeys, ownerOnly}
r.get('/roles', requirePerm('view_users'), async (c) => {
  if (!isSiteAdmin(c.get('user').role)) throw new HttpError(403, 'Owner or admin only'); // mods don't see the permission matrix
  const [counts, s] = await Promise.all([
    all<{ role: string; n: number }>(c.env.DB, 'SELECT role, COUNT(*) AS n FROM users WHERE deleted_at IS NULL GROUP BY role'),
    getAllSettings(c.env),
  ]);
  const byRole = new Map(counts.map((x) => [x.role, Number(x.n)]));
  return c.json({
    roles: ROLES.map((role) => ({ role, rank: rankOf(role), count: byRole.get(role) ?? 0 })),
    permissions: { admin: s.role_permissions.admin, mod: s.role_permissions.mod, trial: s.role_permissions.trial },
    allKeys: [...ALL_KEYS],
    ownerOnly: [...OWNER_ONLY],
  });
});

// POST /owner/transfer {userId, password} -> {owner, me}. Owner only (transfer_ownership). The caller becomes admin.
r.post('/owner/transfer', requirePerm('transfer_ownership'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, transferSchema);
  const actor = c.get('user');
  if (!(await verifyPassword(b.password, actor.password_hash))) throw new HttpError(401, 'Password is incorrect');
  if (b.userId === actor.id) throw new HttpError(400, 'You already own this account');
  const target = await userRow(db, b.userId);
  if (!target) throw new HttpError(404, 'User not found');
  if (target.banned_at != null) throw new HttpError(400, 'A banned account cannot become the owner');
  await batch(db, [
    stmt(db, "UPDATE users SET role = 'admin' WHERE id = ? AND role = 'owner'", actor.id),
    stmt(db, "UPDATE users SET role = 'owner' WHERE id = ?", target.id),
    auditStmt(env, actor.id, 'owner.transfer', 'user', target.id, { from: actor.id, to: target.id }),
  ]);
  const [newOwner, newAdmin, s, on] = await Promise.all([
    userRow(db, target.id), userRow(db, actor.id), getAllSettings(env), online(c),
  ]);
  if (!newOwner || !newAdmin) throw new HttpError(500, 'Internal server error');
  const ownerMe = toMe(newOwner, on, effectivePermissions(newOwner.role, s.role_permissions, newOwner));
  const adminMe = toMe(newAdmin, on, effectivePermissions(newAdmin.role, s.role_permissions, newAdmin));
  await emitToUser(env, target.id, 'account:updated', ownerMe);
  await emitToUser(env, actor.id, 'account:updated', adminMe);
  return c.json({ owner: toPublicUser(newOwner, on), me: adminMe });
});

// ---------- users ----------

// GET /users?q=&filter=&page=&format=json|csv
r.get('/users', requirePerm('view_users'), async (c) => {
  const db = c.env.DB;
  const { q, filter, page, format } = query(c, usersQuery);
  if (format === 'csv') need(c, 'export_data');
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push(`(u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})`);
    params.push(likeTerm(q), likeTerm(q));
  }
  where.push('u.deleted_at IS NULL'); // those are under Recently deleted
  if (filter === 'banned') where.push('u.banned_at IS NOT NULL');
  if (filter === 'suspended') { where.push('u.suspended_until > ?'); params.push(now()); }
  if (filter === 'flagged') where.push("EXISTS (SELECT 1 FROM moderation_flags f WHERE f.user_id = u.id AND f.status != 'dismissed')");
  if (filter === 'admins') where.push("u.role IN ('owner', 'admin')");
  if (filter === 'staff') where.push("u.role IN ('owner', 'admin', 'mod', 'trial')");
  if (filter === 'name_held') where.push('u.name_held_at IS NOT NULL');
  if (filter === 'name_locked') where.push('u.name_locked = 1');
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  if (format === 'csv') {
    // Account fields only: password hashes and tokens are never selected.
    const rows = await all<any>(db, `SELECT u.id, u.username, u.display_name, u.role, u.created_at, u.banned_at, u.ban_reason,
        u.suspended_until, u.strikes, u.last_seen, COALESCE(mc.n, 0) AS message_count
      FROM users u LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM messages WHERE kind = 'user' GROUP BY user_id) mc ON mc.user_id = u.id
      ${whereSql} ORDER BY u.id DESC LIMIT ?`, ...params, CSV_MAX);
    const text = csvText(['id', 'username', 'displayName', 'role', 'createdAt', 'bannedAt', 'banReason', 'suspendedUntil',
      'strikes', 'messageCount', 'lastSeen'], rows.map((u) => [
      u.id, u.username, u.display_name, u.role, iso(u.created_at), iso(u.banned_at), u.ban_reason ?? '',
      iso(u.suspended_until), u.strikes ?? 0, u.message_count, iso(u.last_seen),
    ]));
    return csvDownload(c, text, `users-${today()}.csv`);
  }

  const [tot, rows, on] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM users u ${whereSql}`, ...params),
    all<any>(db, `SELECT u.*, ${crCol('u')}
      FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(page)),
    online(c),
  ]);
  const counts = await messageCounts(db); // cached: no per-row COUNT over messages
  for (const u of rows) u.message_count = counts.get(u.id) ?? 0;
  return c.json({ users: rows.map((u) => adminUser(u, on)), total: Number(tot?.n ?? 0) });
});

// Notes of one user, newest first (shared by GET /users/:id and GET /users/:id/notes).
const noteOut = (n: any) => ({
  id: n.id,
  userId: n.user_id,
  kind: n.kind,
  body: n.body,
  createdAt: n.created_at,
  admin: n.admin_id != null ? { id: n.admin_id, displayName: n.admin_name ?? '' } : null,
});
const notesOf = (db: D1Database, uid: number) => all<any>(db,
  `SELECT n.*, u.display_name AS admin_name FROM user_notes n LEFT JOIN users u ON u.id = n.admin_id
    WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 200`, uid);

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
, u.id AS id FROM users u WHERE u.id = ?1`;
const DAILY_SQL = `SELECT CAST(created_at / 86400000 AS INTEGER) AS day, COUNT(*) AS n FROM messages WHERE user_id = ?1 AND kind = 'user' AND created_at > ?2 GROUP BY day`;
r.get('/users/:id/stats', async (c) => {
  if (!(await permissionsFor(c.env, c.get('user'))).includes('view_analytics')) throw new HttpError(403, 'Only the owner can see user statistics');
  const uid = idParam(c, 'id');
  const now = Date.now();
  const since = now - 14 * 86400000;
  // Heavy per-user counts: cached 1 hour across isolates (the drawer and analytics re-open often).
  const [row, daily, badges] = await cached(c.env.DB, `ustats:${uid}`, 60 * 60_000, async () => {
    if (await overReadBudget(c.env.DB)) throw new HttpError(503, STATS_PAUSED);
    return Promise.all([
    first<any>(c.env.DB, STATS_SQL, uid, now - 7 * 86400000, now - 30 * 86400000),
    all<{ day: number; n: number }>(c.env.DB, DAILY_SQL, uid, since),
    earnedBadges(c.env, uid),
  ]);
  });
  if (!row) throw new HttpError(404, 'User not found');
  const counts = new Map(daily.map((d) => [d.day, d.n]));
  const today = Math.floor(now / 86400000);
  const days = Array.from({ length: 14 }, (_, i) => { const d = today - 13 + i; return { day: d * 86400000, count: counts.get(d) ?? 0 }; });
  return c.json({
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

r.get('/users/:id', requirePerm('view_users'), async (c) => {
  const db = c.env.DB;
  const uid = idParam(c, 'id');
  const [row, on] = await Promise.all([userWithCount(db, uid), online(c)]);
  if (!row) throw new HttpError(404, 'User not found');
  // Moderation history (flags) and staff notes only for people the viewer may see staff data on (canViewStaffInfo).
  const staffInfo = canViewStaffInfo(c.get('user'), row);
  const [flagRows, convRows, noteRows, general, devices] = await Promise.all([
    staffInfo ? all<any>(db, `${flagSelect} WHERE f.user_id = ? ORDER BY f.id DESC LIMIT 100`, uid) : Promise.resolve([]),
    all<any>(db, `SELECT c.id, c.type, c.name,
        (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) AS member_count
      FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ? ORDER BY c.updated_at DESC`, uid),
    staffInfo ? notesOf(db, uid) : Promise.resolve([]),
    generalState(db, uid),
    staffInfo ? deviceSummary(db, uid) : Promise.resolve(null),
  ]);
  return c.json({
    general,
    devices,
    user: adminUser(row, on),
    flags: await serializeFlags(c.env, flagRows),
    conversations: convRows.map((cv) => ({ id: cv.id, type: cv.type, name: cv.name, memberCount: cv.member_count })),
    notes: noteRows.map(noteOut),
    ...(staffInfo ? {} : { staffInfoHidden: true }),
  });
});

// ---- device bans ----
// POST /users/:id/devices {action: 'exempt'|'unexempt'|'clear'} -> {devices}. manage_safety (owner). Exempt links are
// ignored when a device's sign-ups are checked; clear forgets every device this user was seen on.
const deviceActionSchema = z.object({ action: z.enum(['exempt', 'unexempt', 'clear']) });
r.post('/users/:id/devices', requirePerm('manage_safety'), async (c) => {
  const db = c.env.DB;
  const uid = idParam(c, 'id');
  const { action } = await body(c, deviceActionSchema);
  if (!(await userRow(db, uid))) throw new HttpError(404, 'User not found');
  await applyDeviceAction(db, uid, action);
  await audit(c.env, c.get('user').id, `user.devices_${action}`, 'user', uid, {});
  return c.json({ devices: await deviceSummary(db, uid) });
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
async function deviceBanTarget(c: Ctx) {
  const target = await userRow(c.env.DB, idParam(c, 'id'));
  if (!target) throw new HttpError(404, 'User not found');
  return target;
}
r.get('/users/:id/device-ban', requirePerm('manage_safety'), async (c) => {
  const target = await deviceBanTarget(c);
  return c.json({ deviceBan: await deviceBanInfo(c.env.DB, target.id) });
});
r.post('/users/:id/device-ban', requirePerm('manage_safety'), async (c) => {
  const env = c.env;
  const actor = c.get('user');
  const { reason = '', days = null } = await body(c, deviceBanSchema);
  const target = await deviceBanTarget(c);
  if (target.id === actor.id || await sharesDevice(env.DB, target.id, actor.id)) {
    throw new HttpError(400, 'One of these devices is also linked to your own account');
  }
  actOnOrThrow(c, actor, target, 'manage_safety');
  const res = await banUserDevices(env.DB, target.id, actor.id, { reason, days });
  if (!res) throw new HttpError(400, 'No devices are linked to this account');
  await audit(env, actor.id, 'device.banned', 'user', target.id, { devices: res.devices, accounts: res.accounts, reason, days });
  later(c, (async () => { for (const id of res.accounts) await disconnectUser(env, id); })());
  return c.json({ deviceBan: await deviceBanInfo(env.DB, target.id) });
});
r.delete('/users/:id/device-ban', requirePerm('manage_safety'), async (c) => {
  const target = await deviceBanTarget(c);
  const n = await unbanUserDevices(c.env.DB, target.id);
  await audit(c.env, c.get('user').id, 'device.unbanned', 'user', target.id, { devices: n });
  return c.json({ deviceBan: await deviceBanInfo(c.env.DB, target.id) });
});
// ---- end device ban ----

/** The user's own #general state: hidden from their sidebar (archived) and their notification level. */
async function generalState(db: D1Database, uid: number) {
  const m = await first<{ archived: number; notify: string | null }>(db,
    `SELECT cm.archived, cm.notify FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
     WHERE c.global_kind = 'general' AND cm.user_id = ?`, uid);
  return { hidden: !!m?.archived, notify: m?.notify ?? 'mentions' };
}

// POST /users/:id/general/reset -> {general}: unhide #general and put its notifications back to 'mentions'.
r.post('/users/:id/general/reset', requirePerm('edit_users'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const actor = c.get('user');
  const uid = idParam(c, 'id');
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) { if (actor.role !== 'owner') throw new HttpError(403, 'You cannot act on this account'); } else actOnOrThrow(c, actor, target, 'edit_users');
  const gen = await first<{ id: number }>(db, "SELECT id FROM conversations WHERE global_kind = 'general'");
  if (!gen) throw new HttpError(404, '#general does not exist');
  await batch(db, [
    stmt(db, `INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify) VALUES (?, ?, 'member', ?, 'mentions')`, gen.id, uid, now()),
    stmt(db, "UPDATE conversation_members SET archived = 0, notify = 'mentions', muted = 0 WHERE conversation_id = ? AND user_id = ?", gen.id, uid),
    auditStmt(env, actor.id, 'user.general_reset', 'user', uid, {}),
  ]);
  await emitToUser(env, uid, 'conversation:updated', { id: gen.id });
  return c.json({ general: await generalState(db, uid) });
});

// PATCH /users/:id. Each field is checked against its permission; the hierarchy and self rules apply to the target.
// resetStrikes: strikes become 0 and every non-dismissed flag of the user is marked dismissed (reviewedBy = acting
// staff); messages hidden only by those flags are un-hidden. Profile edits write one user.edit audit with the changes.
r.patch('/users/:id', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, patchUserSchema);
  const uid = idParam(c, 'id');
  const actor = c.get('user');
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  const s = await getAllSettings(env);
  const self = uid === actor.id;
  const roleChange = b.role !== undefined && b.role !== target.role;
  const wasBanned = target.banned_at != null;
  const willBan = b.banned === true && !wasBanned;
  const willUnban = b.banned === false && wasBanned;
  const suspending = typeof b.suspendedUntil === 'number';
  const profileFields = (['displayName', 'username', 'bio'] as const).filter((k) => b[k] !== undefined);
  const banAction = b.banned !== undefined || (b.banReason !== undefined && wasBanned);
  const reason = (b.reason ?? b.banReason ?? '').trim();

  if (self && roleChange) throw new HttpError(400, 'You cannot change your own role');
  if (self && b.banned === true) throw new HttpError(400, 'You cannot ban yourself');
  if (self && b.suspendedUntil) throw new HttpError(400, 'You cannot suspend yourself');
  if (self && profileFields.length && actor.role !== 'owner') throw new HttpError(400, 'Change your own name and handle in Settings');
  // Only the owner may touch their own account here (resetStrikes/unban/etc. on yourself are refused, as in server/).
  if (self && actor.role !== 'owner' && Object.values(b).some((v) => v !== undefined)) throw new HttpError(403, 'You cannot act on this user');

  // Permission per field present in the request.
  if (b.role !== undefined) need(c, 'manage_roles');
  if (banAction) need(c, 'ban_users');
  if (b.suspendedUntil !== undefined) need(c, 'suspend_users');
  if (b.resetStrikes) need(c, 'review_flags');
  if (profileFields.length) need(c, 'edit_users');

  if (!self && Object.values(b).some((v) => v !== undefined)) {
    const used = [
      b.role !== undefined && 'manage_roles', banAction && 'ban_users', b.suspendedUntil !== undefined && 'suspend_users',
      b.resetStrikes && 'review_flags', profileFields.length > 0 && 'edit_users',
    ].filter((x): x is string => !!x);
    if (!used.length) actOnOrThrow(c, actor, target);
    for (const perm of used) actOnOrThrow(c, actor, target, perm);
  }
  if (roleChange && !assignableRoles(actor.role).includes(b.role!)) throw new HttpError(403, 'You cannot assign that role');
  if (willBan || suspending) requireReason(s, reason);
  await assertWithinLimit(env, s, actor, (willBan ? 1 : 0) + (suspending ? 1 : 0));
  if (b.username !== undefined && b.username !== target.username) {
    if (await first(db, 'SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?', b.username, uid)) {
      throw new HttpError(409, 'Username is already taken');
    }
  }

  // Profile changes, old and new, for the audit (only fields that really change).
  const changes: Record<string, [string, string]> = {};
  if (b.displayName !== undefined && b.displayName !== target.display_name) changes.displayName = [target.display_name, b.displayName];
  if (b.username !== undefined && b.username !== target.username) changes.username = [target.username, b.username];
  if (b.bio !== undefined && b.bio !== target.bio) changes.bio = [target.bio, b.bio];

  const t = now();
  const who = { type: 'user', id: uid, label: `${target.display_name} (@${target.username})` };
  const banText = b.banReason ?? reason;
  const writes: D1PreparedStatement[] = [];
  if (roleChange) {
    writes.push(stmt(db, 'UPDATE users SET role = ? WHERE id = ?', b.role, uid));
    writes.push(auditStmt(env, actor.id, 'user.role', 'user', uid, { from: target.role, to: b.role }));
  }
  if (willBan) {
    writes.push(stmt(db, 'UPDATE users SET banned_at = ?, ban_reason = ?, token_version = token_version + 1 WHERE id = ?', t, banText, uid));
    writes.push(auditStmt(env, actor.id, 'user.ban', 'user', uid, { reason: banText }));
  } else if (willUnban) {
    writes.push(stmt(db, 'UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?', uid));
    writes.push(auditStmt(env, actor.id, 'user.unban', 'user', uid, {}));
  } else if (wasBanned && b.banReason !== undefined) {
    writes.push(stmt(db, 'UPDATE users SET ban_reason = ? WHERE id = ?', b.banReason ?? '', uid));
  }
  if (b.suspendedUntil !== undefined) {
    writes.push(stmt(db, 'UPDATE users SET suspended_until = ? WHERE id = ?', b.suspendedUntil, uid));
    writes.push(auditStmt(env, actor.id, b.suspendedUntil ? 'user.suspend' : 'user.unsuspend', 'user', uid,
      b.suspendedUntil ? { until: b.suspendedUntil, reason } : { until: b.suspendedUntil }));
  }
  if (b.resetStrikes) {
    const open = await all<{ id: number }>(db, "SELECT id FROM moderation_flags WHERE user_id = ? AND status != 'dismissed'", uid);
    if (open.length) {
      writes.push(stmt(db, "UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE user_id = ? AND status != 'dismissed'", actor.id, t, uid));
      // Messages of the flags dismissed just above (identified by this batch's timestamp) un-hide unless still held.
      writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id IN (
          SELECT message_id FROM moderation_flags WHERE user_id = ? AND status = 'dismissed' AND reviewed_at = ? AND reviewed_by = ?
        ) AND ${NO_BLOCKING}`, uid, t, actor.id));
    }
    writes.push(stmt(db, 'UPDATE users SET strikes = 0 WHERE id = ?', uid));
    writes.push(auditStmt(env, actor.id, 'user.reset_strikes', 'user', uid, { dismissed: open.length }));
  }
  const changedKeys = Object.keys(changes) as (keyof typeof changes)[];
  if (changedKeys.length) {
    const COL: Record<string, string> = { displayName: 'display_name', username: 'username', bio: 'bio' };
    writes.push(stmt(db, `UPDATE users SET ${changedKeys.map((k) => `${COL[k]} = ?`).join(', ')} WHERE id = ?`,
      ...changedKeys.map((k) => b[k]), uid));
    writes.push(auditStmt(env, actor.id, 'user.edit', 'user', uid, { changes }));
  }
  // A rename by anyone but the owner drops the verified tick (the verified name is gone).
  if ((changes.displayName || changes.username) && actor.role !== 'owner' && target.verified_at != null) writes.push(stmt(db, 'UPDATE users SET verified_at = NULL WHERE id = ?', uid));
  if (writes.length) {
    try {
      await batch(db, writes);
    } catch (e) {
      if (/UNIQUE constraint failed/.test((e as Error).message)) throw new HttpError(409, 'Username is already taken');
      throw e;
    }
  }

  if (willBan) await disconnectUser(env, uid);
  const [updated, on] = await Promise.all([userWithCount(db, uid), online(c)]);
  if (!updated) throw new HttpError(404, 'User not found');
  const updatedPerms = effectivePermissions(updated.role, s.role_permissions, updated);
  await emitToUser(env, uid, 'account:updated', toMe(updated, on, updatedPerms));
  // Already-connected sockets start/stop receiving staff (moderation) events without reconnecting.
  if (roleChange) later(c, hub(env).setStaff({ [uid]: updatedPerms.includes('review_flags') }).catch(() => { /* ignore */ }));
  if (changedKeys.length || roleChange) {
    later(c, (async () => {
      const shared = await all<{ id: number }>(db, `SELECT DISTINCT b.user_id AS id
        FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.user_id = ? AND a.conversation_id NOT IN (SELECT id FROM conversations WHERE is_global = 1)`, uid);
      await emitToUsers(env, [...new Set([uid, ...shared.map((x) => x.id)])], 'user:updated', toPublicUser(updated, on));
    })());
  }
  if (willBan) notifyOwner(c, s, actor, 'user.ban', who);
  if (suspending) notifyOwner(c, s, actor, 'user.suspend', who);
  return c.json(adminUser(updated, on));
});

// POST /users/bulk {ids, action: ban|unban|suspend|unsuspend|logout, reason?, hours?} -> {users}
// The targets load in one query and every one must rank below the actor (the whole request is refused otherwise).
// One UPDATE and one audit INSERT ... SELECT over the id list; one account:updated emit carrying per-user payloads.
r.post('/users/bulk', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, bulkUsersSchema);
  const actor = c.get('user');
  const ids = [...new Set(b.ids)];
  if (ids.includes(actor.id)) throw new HttpError(400, 'You cannot apply a bulk action to yourself');
  need(c, b.action === 'ban' || b.action === 'unban' ? 'ban_users'
    : b.action === 'logout' ? 'logout_users' : 'suspend_users');
  const s = await getAllSettings(env);
  const J = JSON.stringify(ids);
  const IN = '(SELECT value FROM json_each(?))';
  const targets = await all<UserRow>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN ${IN}`, J);
  const found = new Set(targets.map((u) => u.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new HttpError(404, `User not found: ${missing.join(', ')}`);
  const bulkPerm = b.action === 'ban' || b.action === 'unban' ? 'ban_users' : b.action === 'logout' ? 'logout_users' : 'suspend_users';
  for (const u of targets) actOnOrThrow(c, actor, u, bulkPerm);
  const destructive = b.action === 'ban' || b.action === 'suspend';
  const reason = b.reason ?? '';
  if (destructive) {
    requireReason(s, reason);
    await assertWithinLimit(env, s, actor, targets.length);
  }
  const t = now();
  let update: D1PreparedStatement;
  let auditAction: string;
  let details: Record<string, unknown> = { bulk: true };
  switch (b.action) {
    case 'ban':
      update = stmt(db, `UPDATE users SET banned_at = COALESCE(banned_at, ?), ban_reason = CASE WHEN banned_at IS NULL THEN ? ELSE ban_reason END,
          token_version = token_version + 1 WHERE id IN ${IN}`, t, reason, J);
      auditAction = 'user.ban';
      details = { ...details, reason };
      break;
    case 'unban':
      update = stmt(db, `UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id IN ${IN}`, J);
      auditAction = 'user.unban';
      break;
    case 'suspend': {
      const until = t + (b.hours ?? (Number(s.suspension_hours) || 24)) * 3600e3;
      update = stmt(db, `UPDATE users SET suspended_until = ? WHERE id IN ${IN}`, until, J);
      auditAction = 'user.suspend';
      details = { ...details, until, reason };
      break;
    }
    case 'unsuspend':
      update = stmt(db, `UPDATE users SET suspended_until = NULL WHERE id IN ${IN}`, J);
      auditAction = 'user.unsuspend';
      break;
    case 'logout':
      update = stmt(db, `UPDATE users SET token_version = token_version + 1 WHERE id IN ${IN}`, J);
      auditAction = 'user.logout_all';
      break;
  }
  await batch(db, [
    update,
    stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
      SELECT ?, ?, 'user', value, ?, ? FROM json_each(?) WHERE value IN (SELECT id FROM users)`,
      actor.id, auditAction, JSON.stringify(details), t, J),
  ]);

  const rows = await all<any>(db, `SELECT u.*, ${crCol('u')}
    FROM users u WHERE u.id IN ${IN}`, J);
  const counts = await messageCounts(db);
  for (const u of rows) u.message_count = counts.get(u.id) ?? 0;
  const on = await online(c);
  const byId = new Map(rows.map((u) => [u.id, u]));
  const perUser: Record<number, unknown> = {};
  for (const u of rows) perUser[u.id] = toMe(u, on, effectivePermissions(u.role, s.role_permissions, u));
  await emitToUsers(env, rows.map((u) => u.id), 'account:updated', null, perUser);
  if (b.action === 'ban' || b.action === 'logout') {
    // Close the open sockets after the response (one hub call per user).
    const banned = rows.map((u) => u.id);
    later(c, (async () => { for (const id of banned) await disconnectUser(env, id); })());
  }
  if (destructive && targets.length) {
    notifyOwner(c, s, actor, auditAction, { type: 'user', id: null, label: `${targets.length} users` }, targets.length);
  }
  return c.json({ users: ids.filter((id) => byId.has(id)).map((id) => adminUser(byId.get(id), on)) });
});

// DELETE /users/:id. Reason in the JSON body or ?reason=. Owner only when safety_owner_only_delete is on.
// Mirrors routes/auth.js DELETE /account: the user's memberships/messages go via FK cascade; if they owned a group
// with members left and no other owner, the oldest remaining member is promoted; groups left empty are dropped.
// POST /users/:id/themes {themeId, granted} -> {grantedThemes}. Owner/admin only; admins act on users below them
// (the owner may also act on self). Only themes with an unlock requirement can be granted. Revoking the user's
// current theme resets it to Auto.
r.post('/users/:id/themes', async (c) => {
  const env = c.env;
  const db = env.DB;
  const actor = c.get('user');
  const b = await body(c, z.object({ themeId: z.string().max(32), granted: z.boolean() }));
  const uid = idParam(c, 'id');
  if (!isSiteAdmin(actor.role)) throw new HttpError(403, 'Admin only');
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) { if (actor.role !== 'owner') throw new HttpError(403, 'You cannot act on this account'); } else actOnOrThrow(c, actor, target);
  const theme = THEMES.find((t) => t.id === b.themeId);
  if (!theme) throw new HttpError(400, 'Unknown theme');
  if (!theme.req) throw new HttpError(400, 'That theme is free for everyone');
  const set = new Set(parseGranted(target.granted_themes));
  if (b.granted) set.add(b.themeId); else set.delete(b.themeId);
  const list = THEME_IDS.filter((id) => set.has(id));
  const reset = !b.granted && target.theme === b.themeId;
  await batch(db, [
    stmt(db, 'UPDATE users SET granted_themes = ? WHERE id = ?', list.length ? JSON.stringify(list) : null, uid),
    ...(reset ? [stmt(db, 'UPDATE users SET theme = NULL WHERE id = ?', uid)] : []),
    auditStmt(env, actor.id, 'user.theme_grant', 'user', uid, { themeId: b.themeId, granted: b.granted }),
  ]);
  const [updated, s, on] = await Promise.all([userRow(db, uid), getAllSettings(env), online(c)]);
  if (updated) await emitToUser(env, uid, 'account:updated', toMe(updated, on, effectivePermissions(updated.role, s.role_permissions, updated)));
  return c.json({ grantedThemes: list });
});


r.delete('/users/:id', requirePerm('delete_users'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const uid = idParam(c, 'id');
  const actor = c.get('user');
  if (uid === actor.id) throw new HttpError(400, 'You cannot delete your own account here');
  const s = await getAllSettings(env);
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (s.safety_owner_only_delete && actor.role !== 'owner') throw new HttpError(403, 'Only the owner can delete accounts');
  actOnOrThrow(c, actor, target, 'delete_users');
  const { reason: bodyReason } = await body(c, deleteUserSchema);
  const reason = (bodyReason ?? c.req.query('reason') ?? '').trim();
  requireReason(s, reason);
  await assertWithinLimit(env, s, actor, 1);

  // Hidden and locked now; staff can restore it for a week, then it is erased (account-holds.ts).
  if (target.deleted_at != null) throw new HttpError(400, 'That account is already deleted');
  const { statements, chats: survivorIds } = await holdAccountStatements(env, uid, { source: 'admin', by: actor.id, reason });
  await batch(db, [...statements, auditStmt(env, actor.id, 'user.delete', 'user', uid, { username: target.username, reason })]);
  const survivors = survivorIds.map((id) => ({ id }));
  await disconnectUser(env, uid);
  // Refresh each surviving conversation for its remaining members (one serialization per conversation, after the response).
  later(c, (async () => {
    await emitConversationRefresh(env, survivors.map((x) => x.id));
  })());
  notifyOwner(c, s, actor, 'user.delete', { type: 'user', id: uid, label: `${target.display_name} (@${target.username})` });
  return c.body(null, 204);
});

// POST /users/:id/reset-password (reset_passwords). Your own password is changed in Settings; another account needs rank.
r.post('/users/:id/reset-password', requirePerm('reset_passwords'), async (c) => {
  const env = c.env;
  const b = await body(c, resetPasswordSchema);
  const uid = idParam(c, 'id');
  const actor = c.get('user');
  const target = await userRow(env.DB, uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid === actor.id) throw new HttpError(400, 'Use Settings to change your own password');
  actOnOrThrow(c, actor, target, 'reset_passwords');
  const hash = await hashPassword(b.newPassword);
  await batch(env.DB, [
    stmt(env.DB, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', hash, uid),
    auditStmt(env, actor.id, 'user.reset_password', 'user', uid, {}),
  ]);
  await disconnectUser(env, uid);
  return c.body(null, 204);
});

// POST /users/:id/logout-all (logout_users): bumps token_version (every existing session stops working) and closes its sockets.
r.post('/users/:id/logout-all', requirePerm('logout_users'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const uid = idParam(c, 'id');
  const actor = c.get('user');
  if (uid === actor.id) throw new HttpError(400, 'You cannot log yourself out here');
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  actOnOrThrow(c, actor, target, 'logout_users');
  await batch(db, [
    stmt(db, 'UPDATE users SET token_version = token_version + 1 WHERE id = ?', uid),
    auditStmt(env, actor.id, 'user.logout_all', 'user', uid, {}),
  ]);
  await disconnectUser(env, uid);
  return c.body(null, 204);
});

// ---------- user notes and warnings ----------
// Reads need view_users. Writing a warning needs suspend_users; writing a plain note needs view_users. Hierarchy applies
// to the user the note is about (unless it is yourself).

// GET /users/:id/notes -> {notes}
r.get('/users/:id/notes', requirePerm('view_users'), async (c) => {
  const uid = idParam(c, 'id');
  const target = await first<{ id: number; role: string }>(c.env.DB, 'SELECT id, role FROM users WHERE id = ?', uid);
  if (!target) throw new HttpError(404, 'User not found');
  // Staff notes on admins/mods/the owner stay hidden from those below them (canViewStaffInfo): an empty list, not an error.
  if (!canViewStaffInfo(c.get('user'), target)) return c.json({ notes: [], staffInfoHidden: true });
  return c.json({ notes: (await notesOf(c.env.DB, uid)).map(noteOut) });
});

// POST /users/:id/notes {body, kind: 'note'|'warning'} -> 201 {note}. A warning is also pushed to the user live.
r.post('/users/:id/notes', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, noteSchema);
  const uid = idParam(c, 'id');
  const actor = c.get('user');
  need(c, b.kind === 'warning' ? 'suspend_users' : 'view_users');
  const target = await userRow(db, uid);
  if (!target) throw new HttpError(404, 'User not found');
  if (uid !== actor.id) actOnOrThrow(c, actor, target, b.kind === 'warning' ? 'suspend_users' : 'view_users');
  const t = now();
  const [ins] = await batch(db, [
    stmt(db, `INSERT INTO user_notes (user_id, admin_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *`,
      uid, actor.id, b.kind, b.body, t),
    auditStmt(env, actor.id, b.kind === 'warning' ? 'user.warning' : 'user.note', 'user', uid, { kind: b.kind }),
  ]);
  const row = (ins as unknown as { results?: any[] }).results?.[0];
  if (!row) throw new HttpError(500, 'Internal server error');
  if (b.kind === 'warning') await emitToUser(env, uid, 'account:warning', { body: b.body, at: t });
  return c.json({ note: noteOut({ ...row, admin_name: actor.display_name }) }, 201);
});

// DELETE /notes/:noteId -> 204 (same permission rule as writing the note's kind)
r.delete('/notes/:noteId', async (c) => {
  const env = c.env;
  const nid = idParam(c, 'noteId');
  const actor = c.get('user');
  const note = await first<{ id: number; user_id: number; kind: string }>(env.DB,
    'SELECT id, user_id, kind FROM user_notes WHERE id = ?', nid);
  if (!note) throw new HttpError(404, 'Note not found');
  need(c, note.kind === 'warning' ? 'suspend_users' : 'view_users');
  if (note.user_id !== actor.id) {
    const target = await userRow(env.DB, note.user_id);
    if (target) actOnOrThrow(c, actor, target, note.kind === 'warning' ? 'suspend_users' : 'view_users');
  }
  await batch(env.DB, [
    stmt(env.DB, 'DELETE FROM user_notes WHERE id = ?', nid),
    auditStmt(env, actor.id, 'note.delete', 'user', note.user_id, { noteId: nid, kind: note.kind }),
  ]);
  return c.body(null, 204);
});

// ---------- invites ----------

const INVITE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 10 url-safe characters. Bytes >= 248 are rejected so every character is equally likely (248 = 4 * 62). */
function newInviteCode() {
  const out: string[] = [];
  while (out.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < 10) out.push(INVITE_ALPHABET[b % 62]);
    }
  }
  return out.join('');
}
const inviteOut = (x: any, t = now()) => ({
  code: x.code,
  note: x.note ?? '',
  maxUses: x.max_uses ?? null,
  uses: Number(x.uses ?? 0),
  expiresAt: x.expires_at ?? null,
  createdAt: x.created_at,
  createdBy: x.created_by != null ? { id: x.created_by, displayName: x.creator_name ?? '' } : null,
  active: (x.expires_at == null || x.expires_at > t) && (x.max_uses == null || x.uses < x.max_uses),
});

// GET /invites -> {invites} newest first
r.get('/invites', requirePerm('manage_invites'), async (c) => {
  const rows = await all<any>(c.env.DB, `SELECT i.*, u.display_name AS creator_name FROM invites i
    LEFT JOIN users u ON u.id = i.created_by ORDER BY i.created_at DESC, i.code LIMIT 200`);
  const t = now();
  return c.json({ invites: rows.map((x) => inviteOut(x, t)) });
});

// POST /invites {maxUses?, expiresInHours?, note?} -> 201 {invite}
r.post('/invites', requirePerm('manage_invites'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, inviteSchema);
  const admin = c.get('user');
  const t = now();
  const expiresAt = b.expiresInHours ? t + b.expiresInHours * 3600e3 : null;
  const maxUses = b.maxUses ?? null;
  const note = (b.note ?? '').trim();
  let row: any = null;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    try {
      row = await stmt(db, `INSERT INTO invites (code, created_by, note, max_uses, uses, expires_at, created_at)
        VALUES (?, ?, ?, ?, 0, ?, ?) RETURNING *`, newInviteCode(), admin.id, note, maxUses, expiresAt, t).first<any>();
    } catch (e) {
      if (!/UNIQUE constraint failed/.test((e as Error).message)) throw e; // astronomically rare code clash: retry
    }
  }
  if (!row) throw new HttpError(500, 'Could not create an invite, please try again');
  await audit(env, admin.id, 'invite.create', 'invite', null, { code: row.code, maxUses, expiresAt, note });
  return c.json({ invite: inviteOut({ ...row, creator_name: admin.display_name }, t) }, 201);
});

// DELETE /invites/:code -> 204 (revokes the code)
r.delete('/invites/:code', requirePerm('manage_invites'), async (c) => {
  const env = c.env;
  const code = c.req.param('code');
  const res = await run(env.DB, 'DELETE FROM invites WHERE code = ?', code);
  if (!res.changes) throw new HttpError(404, 'Invite not found');
  await audit(env, c.get('user').id, 'invite.delete', 'invite', null, { code });
  return c.body(null, 204);
});

// ---------- blocklist ----------

// POST /blocklist/test {text} -> {matches:[{id, pattern, action}]} against the saved blocklist
r.post('/blocklist/test', requirePerm('manage_blocklist'), async (c) => {
  const { text } = await body(c, blocklistTestSchema);
  const entries = (await getSetting(c.env, 'blocklist')) as BlocklistEntry[];
  const matches = matchBlocklist(text, entries).map((m) => ({ id: m.id, pattern: m.pattern, action: m.action }));
  return c.json({ matches });
});

// ---------- conversations ----------

// GET /conversations?q=&page=
r.get('/conversations', requirePerm('view_conversations'), async (c) => {
  const db = c.env.DB;
  const { q, page } = query(c, conversationsQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    const like = likeTerm(q);
    where.push(`(c.name LIKE ? ${LIKE_ESCAPE} OR EXISTS (
      SELECT 1 FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = c.id AND (u.username LIKE ? ${LIKE_ESCAPE} OR u.display_name LIKE ? ${LIKE_ESCAPE})))`);
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM conversations c ${whereSql}`, ...params),
    all<any>(db, `SELECT c.id, c.type, c.name, c.created_at, c.updated_at,
        (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS member_count,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
        (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at
      FROM conversations c ${whereSql} ORDER BY c.updated_at DESC, c.id DESC LIMIT ? OFFSET ?`,
      ...params, PAGE_SIZE, offsetOf(page)),
  ]);
  // Members for the whole page in one query (not one per row).
  const ids = rows.map((x) => x.id);
  const members = ids.length ? await all<any>(db, `SELECT cm.conversation_id, u.id, u.username, u.display_name
      FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id IN (SELECT value FROM json_each(?)) ORDER BY cm.joined_at, u.id`, JSON.stringify(ids)) : [];
  const membersBy = new Map<number, any[]>();
  for (const m of members) {
    if (!membersBy.has(m.conversation_id)) membersBy.set(m.conversation_id, []);
    membersBy.get(m.conversation_id)!.push({ id: m.id, username: m.username, displayName: m.display_name });
  }
  return c.json({
    conversations: rows.map((cv) => ({
      id: cv.id,
      type: cv.type,
      name: cv.name,
      createdAt: cv.created_at,
      updatedAt: cv.updated_at,
      memberCount: cv.member_count,
      messageCount: cv.message_count,
      lastMessageAt: cv.last_message_at ?? null,
      members: membersBy.get(cv.id) ?? [],
    })),
    total: Number(tot?.n ?? 0),
  });
});

// GET /conversations/:id/messages?before=|after=|around= &limit= &reason=
// Admins read any conversation, including hidden bodies. With safety_transcript_reason on, ?reason= (>= 3 characters) is
// required. Each admin/conversation/reason view is audited at most once an hour.
// before: {messages, hasMore, hasNewer:false}; around: {messages, hasMore, hasNewer} centred on the id;
// after: {messages, hasNewer} (the newer page).
r.get('/conversations/:id/messages', requirePerm('view_conversations'), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const convId = idParam(c, 'id');
  const conv = await first<any>(db, 'SELECT id, global_kind FROM conversations WHERE id = ?', convId);
  if (!conv || courtHidden(conv, user.role)) throw new HttpError(404, 'Conversation not found');
  const { before, after, around, limit, reason: rawReason } = query(c, messagesQuery);
  const reason = (rawReason ?? '').length >= 3 ? (rawReason ?? '') : '';
  const s = await getAllSettings(c.env);
  if (s.safety_transcript_reason && !reason) throw new HttpError(400, 'Please give a reason');

  const key = `${user.id}:${convId}:${reason}`;
  const ts = now();
  if (ts - (viewLog.get(key) ?? 0) > VIEW_AUDIT_MS) {
    await audit(c.env, user.id, 'view_conversation', 'conversation', convId, reason ? { reason } : {});
    viewLog.set(key, ts);
  }
  const ser = async (rows: any[]) => serializeMessages(c.env, rows, user, await online(c));

  if (after) {
    const rows = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?', convId, after, limit + 1);
    return c.json({ messages: await ser(rows.slice(0, limit)), hasNewer: rows.length > limit });
  }
  if (around) {
    const half = Math.floor(limit / 2);
    const older = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, around, half + 1);
    const newer = await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id >= ? ORDER BY id ASC LIMIT ?', convId, around, limit - half + 1);
    const page = [...older.slice(0, half).reverse(), ...newer.slice(0, limit - half)];
    return c.json({
      messages: await ser(page),
      hasMore: older.length > half,
      hasNewer: newer.length > limit - half,
    });
  }
  const rows = before
    ? await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', convId, before, limit + 1)
    : await all<any>(db, 'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', convId, limit + 1);
  const hasMore = rows.length > limit;
  return c.json({ messages: await ser(rows.slice(0, limit).reverse()), hasMore, hasNewer: false });
});

// ---------- messages ----------

// DELETE /messages/:id (soft delete; delete_messages). Counts toward the hourly limit when it actually deletes.
r.delete('/messages/:id', requirePerm('delete_messages'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const mid = idParam(c, 'id');
  const row = await msgRow(db, mid);
  if (!row) throw new HttpError(404, 'Message not found');
  const actor = c.get('user');
  await assertMessageReach(c, [row.user_id], 'delete_messages');
  if (row.deleted_at == null) {
    const s = await getAllSettings(env);
    await assertWithinLimit(env, s, actor, 1);
    const at = now();
    const keep = retainStatement(env, s, mid, actor.id, at); // ---- deleted retention ---- copy for staff first
    await batch(db, [
      ...(keep ? [keep] : []),
      stmt(db, `UPDATE messages SET body = '', deleted_at = ?, attachment_url = NULL, attachment_name = NULL, attachment_type = NULL
        WHERE id = ?`, at, mid),
      stmt(db, 'DELETE FROM reactions WHERE message_id = ?', mid),
      stmt(db, 'DELETE FROM bookmarks WHERE message_id = ?', mid),
      auditStmt(env, actor.id, 'message.delete', 'message', mid, { conversationId: row.conversation_id, authorId: row.user_id }),
    ]);
    await broadcastMessage(env, await online(c), row.conversation_id, mid);
    notifyOwner(c, s, actor, 'message.delete', { type: 'message', id: mid, label: `Message #${mid}` });
  }
  return c.body(null, 204);
});

// DELETE /messages/:id/permanent (delete_messages): removes an already-deleted message's placeholder row for good, plus
// the kept staff copy. Replies keep working (reply_to_id SET NULL), reactions/bookmarks cascade. Two queries + one batch.
r.delete('/messages/:id/permanent', requirePerm('delete_messages'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const mid = idParam(c, 'id');
  const row = await msgRow(db, mid);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at == null) throw new HttpError(409, 'Delete the message first');
  const actor = c.get('user');
  await assertMessageReach(c, [row.user_id], 'delete_messages');
  await batch(db, [
    stmt(db, 'DELETE FROM deleted_messages WHERE message_id = ?', mid),
    stmt(db, 'DELETE FROM messages WHERE id = ?', mid),
    auditStmt(env, actor.id, 'message.purge', 'message', mid, { conversationId: row.conversation_id, authorId: row.user_id }),
  ]);
  await emitToConversation(env, row.conversation_id, 'message:removed', { conversationId: row.conversation_id, messageId: mid });
  return c.body(null, 204);
});

// POST /messages/:id/hide {hidden} (hide_messages)
r.post('/messages/:id/hide', requirePerm('hide_messages'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, z.strictObject({ hidden: z.boolean() }));
  const mid = idParam(c, 'id');
  const row = await msgRow(db, mid);
  if (!row) throw new HttpError(404, 'Message not found');
  const user = c.get('user');
  await assertMessageReach(c, [row.user_id], 'hide_messages');
  const hidden = b.hidden;
  await batch(db, [
    stmt(db, 'UPDATE messages SET hidden_at = ? WHERE id = ?', hidden ? (row.hidden_at ?? now()) : null, mid),
    auditStmt(env, user.id, hidden ? 'message.hide' : 'message.unhide', 'message', mid, { conversationId: row.conversation_id }),
  ]);
  const on = await online(c);
  await broadcastMessage(env, on, row.conversation_id, mid);
  // The admin's response carries the full (admin) view, including the flag id.
  const fresh = await msgRow(db, mid);
  return c.json({ message: fresh ? await serializeMessageRow(env, fresh, user, on) : null });
});

// ---------- moderation flags ----------

// GET /flags?status=&page=&source=&severity=&category= (review_flags)
// Filters are applied in SQL so `total` counts the filtered set. `category` matches inside the JSON categories array.
r.get('/flags', requirePerm('review_flags'), async (c) => {
  const db = c.env.DB;
  const { status, page, source, severity, category } = query(c, flagsQuery);
  const where: string[] = [];
  const params: unknown[] = [];
  if (status !== 'all') { where.push('f.status = ?'); params.push(status); }
  if (source) { where.push('f.source = ?'); params.push(source); }
  if (severity) { where.push('f.severity = ?'); params.push(severity); }
  if (category) { where.push('EXISTS (SELECT 1 FROM json_each(f.categories) AS j WHERE j.value = ?)'); params.push(category); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM moderation_flags f ${whereSql}`, ...params),
    all<any>(db, `${flagSelect} ${whereSql} ORDER BY f.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(page)),
  ]);
  return c.json({ flags: await serializeFlags(c.env, rows), total: Number(tot?.n ?? 0) });
});

// GET /moderation/stats?days=30 (view_dashboard)
r.get('/moderation/stats', requirePerm('view_dashboard'), async (c) => {
  const { days } = query(c, z.object({ days: daysField(30, 365) }));
  return c.json(await moderationStats(c.env, days));
});

// POST /flags/:id/review {action: 'uphold'|'dismiss'|'reopen'} -> Flag (review_flags)
r.post('/flags/:id/review', requirePerm('review_flags'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, reviewSchema);
  const id = idParam(c, 'id');
  const row = await first<any>(db, 'SELECT * FROM moderation_flags WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Flag not found');
  const user = c.get('user');
  if (b.action === 'dismiss') await dismissable(c, [row]);
  else await assertMessageReach(c, [row.user_id], 'review_flags');
  const t = now();
  const writes: D1PreparedStatement[] = [];
  if (b.action === 'uphold') {
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'upheld', reviewed_by = ?, reviewed_at = ? WHERE id = ?", user.id, t, id));
    if (row.message_id != null) {
      writes.push(stmt(db, "UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?", t, row.message_id));
    }
  } else if (b.action === 'dismiss') {
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE id = ?", user.id, t, id));
    if (row.message_id != null) {
      writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id = ? AND ${NO_BLOCKING}`, row.message_id));
    }
    // Dismissing a name flag approves the name (name-holds.ts).
    if (isNameFlag(row)) {
      writes.push(stmt(db, 'UPDATE users SET name_held_at = NULL, name_held_reason = NULL WHERE id = ? AND name_held_at IS NOT NULL', row.user_id));
      writes.push(auditStmt(env, user.id, 'user.name_hold_approved', 'user', row.user_id, { via: 'flag' }));
    }
  } else {
    // reopen: back to open. An AI/admin flag hides its message again (as when it was first raised, when hide_flagged
    // is on); otherwise the message un-hides unless another flag still holds it.
    const hides = row.source !== 'report' && row.severity !== 'low' && !!(await getSetting(env, 'hide_flagged'));
    writes.push(stmt(db, "UPDATE moderation_flags SET status = 'open', reviewed_by = NULL, reviewed_at = NULL WHERE id = ?", id));
    if (row.message_id != null) {
      if (hides) writes.push(stmt(db, "UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id = ?", t, row.message_id));
      else writes.push(stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id = ? AND ${NO_BLOCKING}`, row.message_id));
    }
  }
  writes.push(auditStmt(env, user.id, `flag.${b.action}`, 'flag', id, { messageId: row.message_id, userId: row.user_id, severity: row.severity }));
  await batch(db, writes);
  await recomputeStrikes(env, row.user_id);

  const on = await online(c);
  if (row.message_id != null) {
    const msg = await msgRow(db, row.message_id);
    if (msg) await emitToConversation(env, msg.conversation_id, 'message:updated', await serializeMessageRow(env, msg, null, on));
  }
  const author = await userRow(db, row.user_id);
  if (isNameFlag(row)) later(c, pushUsers(env, [row.user_id])); // account:updated + user:updated
  else if (author) await emitToUser(env, author.id, 'account:updated', toMe(author, on, await permissionsFor(env, author)));

  const flagRow = await first<any>(db, `${flagSelect} WHERE f.id = ?`, id);
  return c.json(flagRow ? (await serializeFlags(env, [flagRow]))[0] : null);
});

// POST /flags/bulk-review {ids (<=100), action: 'uphold'|'dismiss'} -> {flags} (review_flags)
// One batch: a set-based flag update, the matching message update, one strike recount for all affected users and
// one audit INSERT ... SELECT. Realtime message/account updates go out after the response.
r.post('/flags/bulk-review', requirePerm('review_flags'), async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, bulkReviewSchema);
  const admin = c.get('user');
  const ids = [...new Set(b.ids)];
  let found = await all<any>(db, 'SELECT * FROM moderation_flags WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  if (!found.length) return c.json({ flags: [] });
  if (b.action === 'dismiss') found = await dismissable(c, found);
  else await assertMessageReach(c, found.map((f) => f.user_id), 'review_flags');
  const flagJson = JSON.stringify(found.map((f) => f.id));
  const msgIds = [...new Set(found.map((f) => f.message_id).filter((x): x is number => x != null))];
  const userIds = [...new Set(found.map((f) => f.user_id))];
  const userJson = JSON.stringify(userIds);
  const t = now();
  const FLAGS = '(SELECT value FROM json_each(?))';
  const MSG_OF_FLAGS = `(SELECT message_id FROM moderation_flags WHERE id IN ${FLAGS} AND message_id IS NOT NULL)`;
  const uphold = b.action === 'uphold';

  const writes: D1PreparedStatement[] = [
    stmt(db, `UPDATE moderation_flags SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id IN ${FLAGS}`,
      uphold ? 'upheld' : 'dismissed', admin.id, t, flagJson),
    uphold
      ? stmt(db, `UPDATE messages SET hidden_at = COALESCE(hidden_at, ?), moderation_status = 'flagged' WHERE id IN ${MSG_OF_FLAGS}`, t, flagJson)
      : stmt(db, `UPDATE messages SET ${UNHIDE_SET} WHERE id IN ${MSG_OF_FLAGS} AND ${NO_BLOCKING}`, flagJson),
    strikesStmt(db, userJson),
    // Dismissed name flags approve the name (name-holds.ts).
    ...(uphold ? [] : [
      stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
        SELECT ?, 'user.name_hold_approved', 'user', u.id, '{"via":"flag"}', ? FROM users u WHERE u.name_held_at IS NOT NULL
        AND u.id IN (SELECT user_id FROM moderation_flags WHERE id IN ${FLAGS} AND model LIKE '${NAME_FLAG_MODEL}%')`, admin.id, t, flagJson),
      stmt(db, `UPDATE users SET name_held_at = NULL, name_held_reason = NULL WHERE name_held_at IS NOT NULL
        AND id IN (SELECT user_id FROM moderation_flags WHERE id IN ${FLAGS} AND model LIKE '${NAME_FLAG_MODEL}%')`, flagJson),
    ]),
    stmt(db, `INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at)
      SELECT ?, 'flag.' || ?, 'flag', f.id, json_object('messageId', f.message_id, 'userId', f.user_id, 'severity', f.severity, 'bulk', json('true')), ?
      FROM moderation_flags f WHERE f.id IN ${FLAGS}`, admin.id, b.action, t, flagJson),
  ];
  await batch(db, writes);

  const [authors, rp, on] = await Promise.all([
    all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, userJson),
    rolePermissionsOf(env),
    online(c),
  ]);
  const perUser: Record<number, unknown> = {};
  for (const u of authors) perUser[u.id] = toMe(u, on, effectivePermissions(u.role, rp, u));
  later(c, (async () => {
    await emitMessages(env, msgIds);
    await emitToUsers(env, authors.map((u) => u.id), 'account:updated', null, perUser);
    const named = [...new Set(found.filter((f) => isNameFlag(f)).map((f) => f.user_id))];
    if (!uphold && named.length) await pushUsers(env, named);
  })());

  const flagRows = await all<any>(db, `${flagSelect} WHERE f.id IN ${FLAGS} ORDER BY f.id DESC`, flagJson);
  return c.json({ flags: await serializeFlags(env, flagRows) });
});

// ---------- settings ----------

// GET /settings: readable by every staff user (role_permissions and the safety_* values included).
r.get('/settings', async (c) => c.json(await getPublicSettings(c.env)));

// PATCH /settings. Each key needs its permission (see keyPermission). The API keys are write-only: they are never
// returned or audited (the audit lists key names only). registration_mode and registration_open are kept in sync
// (open <=> true); when both are sent, registration_mode wins.
r.patch('/settings', async (c) => {
  const env = c.env;
  const db = env.DB;
  const b = await body(c, settingsSchema);
  const keys = (Object.keys(b) as (keyof typeof b)[]).filter((k) => b[k] !== undefined);
  for (const k of keys) need(c, keyPermission(k));
  const user = c.get('user');
  const prior = await getAllSettings(env);
  const previousAnnouncement = prior.announcement;

  // Audit values: non-secret, non-announcement settings only (the blocklist is audited by size).
  const values: Record<string, unknown> = {};
  for (const k of keys) if (!SECRET_SETTINGS.has(k) && k !== 'announcement' && k !== 'blocklist') values[k] = b[k];
  if (b.blocklist) values.blocklistEntries = b.blocklist.length;

  const toWrite = new Map<string, unknown>();
  for (const k of keys) toWrite.set(k, b[k]);
  if (b.role_permissions) {
    // A list that was not sent keeps its stored value; owner-only keys are dropped by the normalizer.
    toWrite.set('role_permissions', normalizeRolePermissions({
      admin: b.role_permissions.admin ?? prior.role_permissions.admin,
      mod: b.role_permissions.mod ?? prior.role_permissions.mod,
      trial: b.role_permissions.trial ?? prior.role_permissions.trial,
    }));
  }
  if (b.registration_mode !== undefined) toWrite.set('registration_open', b.registration_mode === 'open');
  else if (b.registration_open !== undefined) toWrite.set('registration_mode', b.registration_open ? 'open' : 'closed');

  invalidateSettings();
  const writes: D1PreparedStatement[] = [];
  if (toWrite.size) {
    // One multi-row upsert (same effect as setSetting per key).
    const entries = [...toWrite];
    const placeholders = entries.map(() => '(?, ?)').join(', ');
    writes.push(stmt(db, `INSERT INTO settings(key, value) VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ...entries.flatMap(([k, v]) => [k, JSON.stringify(v)])));
  }
  writes.push(auditStmt(env, user.id, 'settings.update', 'settings', null, {
    changed: keys,
    ...(Object.keys(values).length ? { values } : {}),
  }));
  await batch(db, writes);

  const s = await getAllSettings(env);
  // The announcement is pushed live only while its scheduled window is open; /api/meta serves it inside the window.
  if (keys.includes('announcement') && b.announcement !== previousAnnouncement && announcementWindowOpen(s)) {
    try { await hub(env).broadcast('announcement', { text: b.announcement }); } catch (err) { console.warn('[admin] announcement broadcast failed', (err as Error)?.message); }
  }
  // A new AI key / provider change may unblock the moderation backlog: run it now instead of waiting for a reset.
  if (keys.some((k) => AI_KEYS.has(k as string))) {
    try { await hub(env).scheduleModeration(0); } catch (err) { console.warn('[admin] could not wake moderation', (err as Error)?.message); }
  }
  // Base role permissions changed: re-flag connected admins/mods as staff or not (mirrors server syncStaffRooms).
  // Only those roles depend on role_permissions; one query for the online ones, one hub call.
  if (b.role_permissions) later(c, (async () => {
    const on = await online(c);
    if (!on.size) return;
    const rows = await all<UserRow>(db, `SELECT u.id, u.role, ${crCol('u')} FROM users u
      WHERE u.role IN ('admin', 'mod', 'trial') AND u.id IN (SELECT value FROM json_each(?))`, JSON.stringify([...on]));
    if (!rows.length) return;
    const staff: Record<number, boolean> = {};
    for (const u of rows) staff[u.id] = effectivePermissions(u.role, s.role_permissions, u).includes('review_flags');
    await hub(env).setStaff(staff);
  })().catch((err) => console.warn('[admin] staff re-sync failed', (err as Error)?.message)));
  // ---- spectate ---- the owner turned live spectating off: end every session but the owner's (one hub call).
  if (b.spectating_enabled === false) later(c, (async () => {
    const owners = await all<{ id: number }>(db, "SELECT id FROM users WHERE role = 'owner'");
    await hub(env).endSpectating({ keep: owners.map((o) => o.id), error: 'Live spectating is turned off' });
  })().catch((err) => console.warn('[admin] spectate shutdown failed', (err as Error)?.message)));
  // ---- media ---- retention changed: wake the hub alarm so the voice sweeper runs now
  if (keys.includes('voice_retention_hours' as any)) {
    try { await hub(env).wakeVoice(true); } catch (err) { console.warn('[admin] could not wake voice sweeper', (err as Error)?.message); }
  }
  return c.json(await getPublicSettings(env, s));
});

// POST /settings/test -> { ok, provider, model, error?, latencyMs } (manage_ai)
r.post('/settings/test', requirePerm('manage_ai'), async (c) => {
  const b: any = await body(c, z.any());
  const provider = (PROVIDERS as readonly string[]).includes(b?.provider) ? b.provider : undefined;
  return c.json(await testConnection(c.env, provider));
});

// GET /moderation/status -> provider quotas/cooldowns + backlog of messages waiting to be scanned (view_dashboard)
r.get('/moderation/status', requirePerm('view_dashboard'), async (c) => c.json(await moderationStatus(c.env)));

// ---------- announcements ----------

// POST /broadcast {text} - sets the announcement banner and pushes it to everyone (broadcast).
r.post('/broadcast', requirePerm('broadcast'), async (c) => {
  const env = c.env;
  const b = await body(c, broadcastSchema);
  invalidateSettings();
  await batch(env.DB, [
    stmt(env.DB, "INSERT INTO settings(key, value) VALUES ('announcement', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(b.text)),
    auditStmt(env, c.get('user').id, 'broadcast', 'settings', null, { text: b.text }),
  ]);
  try { await hub(env).broadcast('announcement', { text: b.text }); } catch (err) { console.warn('[admin] broadcast failed', (err as Error)?.message); }
  return c.json({ announcement: b.text });
});

// ---------- audit ----------

/** Resolves target labels for a page of audit rows: one query per target type present (users, conversations). */
export async function targetLabeler(db: D1Database, rows: any[]) {
  const idsOf = (type: string) => [...new Set(rows.filter((x) => x.target_type === type && x.target_id != null).map((x) => x.target_id as number))];
  const uIds = idsOf('user');
  const cIds = idsOf('conversation');
  const [users, convs] = await Promise.all([
    uIds.length ? all<any>(db, 'SELECT id, username, display_name FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(uIds)) : Promise.resolve([]),
    cIds.length ? all<any>(db, 'SELECT id, name, type FROM conversations WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(cIds)) : Promise.resolve([]),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const convMap = new Map(convs.map((cv) => [cv.id, cv]));
  return (row: any): string | null => {
    const type: string | null = row.target_type ?? null;
    const id: number | null = row.target_id ?? null;
    const details = parseJson(row.details, {}) as Record<string, any>;
    if (!type) return null;
    switch (type) {
      case 'user': {
        const u = id != null ? userMap.get(id) : undefined;
        if (u) return `${u.display_name} (@${u.username})`;
        return details.username ? `${details.username} (deleted)` : `User #${id}`;
      }
      case 'conversation': {
        const cv = id != null ? convMap.get(id) : undefined;
        if (cv) return cv.name || (cv.type === 'dm' ? `Direct message #${id}` : `Group #${id}`);
        return `Conversation #${id}`;
      }
      case 'message': return `Message #${id}`;
      case 'flag': return `Flag #${id}`;
      case 'invite': return details.code ? `Invite ${details.code}` : 'Invite';
      case 'settings': return 'Settings';
      default: return id != null ? `${type} #${id}` : type;
    }
  };
}

// GET /audit?page=&action=&adminId=&from=&to=&format=json|csv (view_audit; csv also needs export_data)
r.get('/audit', requirePerm('view_audit'), async (c) => {
  const db = c.env.DB;
  const q = query(c, auditQuery);
  if (q.format === 'csv') need(c, 'export_data');
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.action) { where.push('a.action = ?'); params.push(q.action); }
  if (q.adminId) { where.push('a.admin_id = ?'); params.push(q.adminId); }
  if (q.from != null) { where.push('a.created_at >= ?'); params.push(q.from); }
  if (q.to != null) { where.push('a.created_at <= ?'); params.push(q.to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const select = `SELECT a.*, u.display_name AS admin_name FROM audit_log a LEFT JOIN users u ON u.id = a.admin_id`;

  if (q.format === 'csv') {
    const rows = await all<any>(db, `${select} ${whereSql} ORDER BY a.id DESC LIMIT ?`, ...params, CSV_MAX);
    const label = await targetLabeler(db, rows);
    const text = csvText(['id', 'createdAt', 'adminId', 'adminName', 'action', 'targetType', 'targetId', 'targetLabel', 'details'],
      rows.map((x) => [
        x.id, iso(x.created_at), x.admin_id ?? '', x.admin_name ?? '', x.action, x.target_type ?? '', x.target_id ?? '',
        label(x) ?? '', x.details,
      ]));
    return csvDownload(c, text, `audit-${today()}.csv`);
  }

  const [tot, rows] = await Promise.all([
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM audit_log a ${whereSql}`, ...params),
    all<any>(db, `${select} ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offsetOf(q.page)),
  ]);
  const label = await targetLabeler(db, rows);
  return c.json({
    entries: rows.map((x) => ({
      id: x.id,
      admin: x.admin_id != null ? { id: x.admin_id, displayName: x.admin_name ?? '' } : null,
      action: x.action,
      target: x.target_type ? { type: x.target_type, id: x.target_id ?? null, label: label(x) } : null,
      targetType: x.target_type ?? null,
      targetId: x.target_id ?? null,
      details: parseJson(x.details, {}),
      createdAt: x.created_at,
    })),
    total: Number(tot?.n ?? 0),
  });
});

export default r;
