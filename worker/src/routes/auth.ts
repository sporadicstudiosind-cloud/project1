import { Hono } from 'hono';
import { assertNameAllowed } from '../name-holds';
import { setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv } from '../env';
import type { UserRow } from '../env';
import { first, all, batch, stmt, inList, run } from '../db';
import { hashPassword, verifyPassword, signToken, COOKIE_NAME, cookieOptions } from '../security';
import { toMe, perMemberConversations, serializeMessageForViewers } from '../serialize';
import { getSetting, hasOwner, permissionsFor, audit } from '../settings';
import { ensureDevice, linkDevice, blockingAccountFor, DEVICE_BLOCKED_MESSAGE } from '../devices';
import { bannedDeviceFresh, requestDeviceIds, noteBlockedAttempt, DEVICE_BANNED_MESSAGE } from '../devices'; // ---- device ban ----
import { emitConversationRefresh, disconnectUser, emitToUsers, conversationMemberIds } from '../hub';
import { recordReferral } from '../referrals';
import { requireAuth, body, online, later, HttpError, type Ctx } from '../http';
import { REQUEST_TTL_MS } from '../approvals';
import { usernameSchema } from '../validation';
import { holdAccountStatements, holdOf, HOLD_DAYS } from '../account-holds';
import { latestAnnouncementId } from './announcements'; // ---- announcements ----

const r = new Hono<AppEnv>();

const AVATAR_PALETTE = [
  '#dc2626', '#f97316', '#eab308', '#22c55e', '#14b8a6',
  '#3b82f6', '#4f46e5', '#9333ea', '#ec4899', '#64748b',
];

const registerSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(40).optional(),
  inviteCode: z.string().trim().max(64).optional(),
  avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), // the colour picked while signing up
  ref: z.string().trim().toLowerCase().max(16).optional(), // a member's invite link code; a bad one is ignored
});
const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});
const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
});

// Lazily computed hash used to keep unknown-user logins on the same PBKDF2 path as real ones.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hashPassword(crypto.randomUUID()));

/** Best-effort per-isolate fixed-window limiter (Workers have no shared memory; each isolate counts on its own). */
const hits = new Map<string, { n: number; reset: number }>();
function rateLimit(c: Ctx, bucket: 'login' | 'sensitive' | 'register' | 'handle', limit: number, message: string) {
  if ((c.env as any).DISABLE_RATE_LIMIT === '1') return;
  const nowMs = Date.now();
  const windowMs = 15 * 60 * 1000;
  const key = `${bucket}:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`;
  let e = hits.get(key);
  if (!e || e.reset <= nowMs) {
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= nowMs) hits.delete(k);
    e = { n: 0, reset: nowMs + windowMs };
    hits.set(key, e);
  }
  e.n++;
  if (e.n > limit) throw new HttpError(429, message);
}

async function setSession(c: Ctx, userId: number) {
  const row = await first<{ token_version: number }>(c.env.DB, 'SELECT token_version FROM users WHERE id = ?', userId);
  const tv = row?.token_version ?? 0;
  setCookie(c, COOKIE_NAME, await signToken(c.env, userId, tv), cookieOptions(c.env));
}
function clearSession(c: Ctx) {
  const o = cookieOptions(c.env);
  deleteCookie(c, COOKIE_NAME, { httpOnly: o.httpOnly, sameSite: o.sameSite, secure: o.secure, path: o.path });
}

const AVATAR_PICK = () => AVATAR_PALETTE[crypto.getRandomValues(new Uint32Array(1))[0] % AVATAR_PALETTE.length];

// Invite codes are consumed with one conditional UPDATE (the check and the increment are the same statement).
// D1 has no transactions, so a failed account insert gives the use back (refundInvite).
const CONSUME_INVITE = `UPDATE invites SET uses = uses + 1 WHERE code = ? AND (max_uses IS NULL OR uses < max_uses)
  AND (expires_at IS NULL OR expires_at > ?) RETURNING code`;
async function consumeInvite(db: D1Database, code: string): Promise<string | null> {
  return (await first<{ code: string }>(db, CONSUME_INVITE, code, Date.now()))?.code ?? null;
}
async function refundInvite(db: D1Database, code: string) {
  await run(db, 'UPDATE invites SET uses = uses - 1 WHERE code = ? AND uses > 0', code);
}

// GET /api/auth/handle/:name -> { free, suggestion? } while someone types a handle on the sign-up screen. Two indexed reads
// at most. It says nothing the sign-up answer does not already say, and past the limit it just stops answering (null).
r.get('/handle/:name', async (c) => {
  const name = c.req.param('name');
  if (!usernameSchema.safeParse(name).success) return c.json({ free: false, suggestion: null });
  try { rateLimit(c, 'handle', 400, ''); } catch { return c.json({ free: null, suggestion: null }); }
  const db = c.env.DB;
  if (!(await first(db, 'SELECT 1 AS x FROM users WHERE username = ? COLLATE NOCASE', name))) return c.json({ free: true, suggestion: null });
  const stem = name.slice(0, 20).replace(/_+$/, '');
  const tries = Array.from({ length: 5 }, (_, i) => `${stem}${i < 2 ? '_' : ''}${10 + (crypto.getRandomValues(new Uint32Array(1))[0] % (i < 3 ? 90 : 900))}`);
  const taken = new Set((await all<{ u: string }>(db, `SELECT username AS u FROM users WHERE username IN (${tries.map(() => '?').join(',')})`, ...tries)).map((x) => x.u.toLowerCase()));
  return c.json({ free: false, suggestion: tries.find((t) => !taken.has(t.toLowerCase())) ?? null });
});

// POST /api/auth/register
// registration_mode: 'open' (anyone), 'invite' (needs a valid inviteCode), 'closed'. The first account is always allowed
// and becomes the owner; its invite code (if any) is ignored.
r.post('/register', async (c) => {
  // Its own, roomier bucket: a whole school or household can share one IP.
  rateLimit(c, 'register', 40, 'Too many sign-ups from this network, please try again in 15 minutes');
  const { username, password, displayName, inviteCode, ref, avatarColor: picked } = await body(c, registerSchema);
  const db = c.env.DB;
  // Independent checks go out together; the answers are still looked at in the same order.
  const deviceId = ensureDevice(c);
  const [taken, anyone, openMode, ban, blockedBy] = await Promise.all([
    first(db, 'SELECT 1 AS x FROM users WHERE username = ? COLLATE NOCASE', username),
    first(db, 'SELECT 1 AS x FROM users LIMIT 1'), getSetting(c.env, 'registration_mode'),
    bannedDeviceFresh(db, [deviceId, ...requestDeviceIds(c)]), blockingAccountFor(db, deviceId),
  ]);
  if (taken) {
    throw new HttpError(409, 'Username is already taken');
  }
  const isFirst = !anyone;
  const mode = isFirst ? 'open' : openMode;
  if (!isFirst && mode === 'closed') {
    throw new HttpError(403, 'Registration is currently closed');
  }
  // Device bans: no new accounts from a device while an account used on it is banned or suspended.
  // ---- device ban ---- (owner blocked this device outright)
  const devBan = isFirst ? null : ban;
  if (devBan) {
    await noteBlockedAttempt(db, devBan, 'register', null, { username });
    throw new HttpError(403, DEVICE_BANNED_MESSAGE, { deviceBlocked: true });
  }
  const blocker = isFirst ? null : blockedBy;
  if (blocker != null) {
    await audit(c.env, null, 'device.signup_blocked', 'user', blocker, { username });
    throw new HttpError(403, DEVICE_BLOCKED_MESSAGE);
  }
  await assertNameAllowed(c.env, username, displayName ?? username); // ---- name holds ---- 400 "Pick a different name"
  const passwordHash = await hashPassword(password);
  const avatarColor = picked?.toLowerCase() ?? AVATAR_PICK();
  let consumedInvite: string | null = null;
  if (!isFirst && mode === 'invite') {
    consumedInvite = inviteCode ? await consumeInvite(db, inviteCode) : null;
    if (!consumedInvite) throw new HttpError(403, 'Invalid or expired invite code');
  }
  // D1 has no transactions: decide "first user" right before the insert (the hash above is the slow part, so a
  // concurrent registration can still slip in; the post-insert check below repairs that).
  const countNow = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM users');
  const role = countNow?.n === 0 ? 'owner' : 'user';
  let user: UserRow | null;
  try {
    user = await stmt(db, `INSERT INTO users (username, display_name, password_hash, avatar_color, created_at, role)
      VALUES (?, ?, ?, ?, ?, ?) RETURNING *`, username, displayName ?? username, passwordHash, avatarColor, Date.now(), role)
      .first<UserRow>();
  } catch (e) {
    if (consumedInvite) await refundInvite(db, consumedInvite);
    // Lost a race with another registration of the same username.
    if (/UNIQUE constraint failed/.test((e as Error).message)) throw new HttpError(409, 'Username is already taken');
    throw e;
  }
  if (!user) {
    if (consumedInvite) await refundInvite(db, consumedInvite);
    throw new HttpError(500, 'Internal server error');
  }
  // Everyone is in every site-wide channel (suggestion box + #general); a no-op when they do not exist yet.
  await run(db, `INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
    SELECT id, ?, 'member', ?, 'mentions' FROM conversations WHERE global_kind IN ('suggestions', 'general')`, user.id, Date.now());
  // "👋 Welcome {name}! Say hi" in #general: a system message authored by the newcomer, fanned out in ONE hub call.
  const general = await first<{ id: number }>(db, "SELECT id FROM conversations WHERE global_kind = 'general'");
  if (general) {
    const t = Date.now();
    const ins = await run(db, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')",
      general.id, user.id, `👋 Welcome ${user.display_name}! Say hi`, t);
    await run(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, general.id);
    later(c, (async () => {
      const row = await first<any>(db, 'SELECT * FROM messages WHERE id = ?', ins.lastInsertRowid);
      if (!row) return;
      const copies = await serializeMessageForViewers(c.env, row, [{ id: -1, role: 'user' }]);
      await emitToUsers(c.env, await conversationMemberIds(c.env, general.id), 'message:new', copies[-1]);
    })());
  }
  if (user.role === 'user' && !(await hasOwner(c.env))) {
    // Race: two first registrations both saw zero users. Promote the oldest account so the instance has an owner.
    const promoted = await first<{ id: number }>(db, "UPDATE users SET role = 'owner' WHERE id = (SELECT MIN(id) FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner') RETURNING id");
    if (promoted?.id === user.id) user.role = 'owner';
  }
  if (user.role === 'owner') {
    // Race: two first registrations both became owner. The lowest id keeps it; any other owner steps down to admin.
    const stepped = await run(db, "UPDATE users SET role = 'admin' WHERE id = ? AND role = 'owner' AND EXISTS (SELECT 1 FROM users WHERE role = 'owner' AND id < ?)", user.id, user.id);
    if (stepped.changes) user.role = 'admin';
  }
  if (ref) {
    try {
      const inviter = await recordReferral(c.env, ref, user, deviceId); // before linkDevice: it looks for earlier accounts
      if (inviter) later(c, emitToUsers(c.env, [inviter.id], 'referral:update', { kind: 'joined', name: user.display_name }));
    } catch (e) { console.error('referral failed', e); } // never costs anyone their sign-up
  }
  await linkDevice(db, deviceId, user.id);
  await setSession(c, user.id);
  return c.json({ user: toMe(user, await online(c), await permissionsFor(c.env, user)), latestAnnouncementId: await latestAnnouncementId(c.env) }, 201);
});

// POST /api/auth/login
r.post('/login', async (c) => {
  rateLimit(c, 'login', 60, 'Too many login attempts, please try again later');
  const { username, password } = await body(c, loginSchema);
  const user = await first<UserRow>(c.env.DB, 'SELECT * FROM users WHERE username = ? COLLATE NOCASE', username);
  // Always run one PBKDF2 verification so unknown usernames are not distinguishable by timing.
  const ok = await verifyPassword(password, user ? user.password_hash : await getDummyHash());
  // ---- device ban ---- refused before anything else; a correct password still links the account (alt detection).
  const loginDevice = ensureDevice(c);
  const devBan = await bannedDeviceFresh(c.env.DB, [loginDevice, ...requestDeviceIds(c)]);
  if (devBan) {
    if (user && ok) await linkDevice(c.env.DB, loginDevice, user.id);
    await noteBlockedAttempt(c.env.DB, devBan, 'login', user && ok ? user.id : null, { username });
    throw new HttpError(403, DEVICE_BANNED_MESSAGE, { deviceBlocked: true });
  }
  if (!user || !ok) throw new HttpError(401, 'Invalid username or password');
  // Linked even for a banned account (right password), so its device cannot then be used to sign up again.
  await linkDevice(c.env.DB, loginDevice, user.id);
  if (user.deleted_at != null) {
    const hold = await holdOf(c.env.DB, user.id);
    const day = new Date(hold?.purge_at ?? Date.now()).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
    throw new HttpError(403, `This account was deleted. Staff can bring it back until ${day}; after that it is erased.`);
  }
  if (user.banned_at) throw new HttpError(403, 'This account has been banned', { reason: user.ban_reason ?? '' });
  await setSession(c, user.id);
  return c.json({ user: toMe(user, await online(c), await permissionsFor(c.env, user)), latestAnnouncementId: await latestAnnouncementId(c.env) });
});

// POST /api/auth/logout
r.post('/logout', (c) => {
  clearSession(c);
  return c.body(null, 204);
});

// GET /api/auth/me
r.get('/me', requireAuth, async (c) => {
  const me = c.get('user');
  // Session refresh: throttled to one write per device+user per day (and per isolate memo), after the response.
  later(c, linkDevice(c.env.DB, ensureDevice(c), me.id));
  // ---- announcements ---- latest id for the unread dot (cached per isolate, see routes/announcements.ts)
  // ---- owner powers ---- how many staff requests wait for the owner's yes (one indexed count, for the owner only)
  const [on, perms, latest, waiting] = await Promise.all([
    online(c), permissionsFor(c.env, me), latestAnnouncementId(c.env),
    me.role === 'owner' ? first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM staff_requests WHERE status = 'waiting' AND created_at > ?", Date.now() - REQUEST_TTL_MS) : null,
  ]);
  return c.json({ user: toMe(me, on, perms), latestAnnouncementId: latest, ...(waiting?.n ? { staffWaiting: waiting.n } : {}) });
});

// POST /api/auth/change-password
r.post('/change-password', requireAuth, async (c) => {
  rateLimit(c, 'sensitive', 10, 'Too many attempts, please try again later');
  const { currentPassword, newPassword } = await body(c, changePasswordSchema);
  const user = c.get('user');
  if (!(await verifyPassword(currentPassword, user.password_hash))) {
    throw new HttpError(401, 'Current password is incorrect');
  }
  const newHash = await hashPassword(newPassword);
  // Bumping token_version revokes every other session (their tokens carry the old version).
  await first(c.env.DB, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ? RETURNING id', newHash, user.id);
  await setSession(c, user.id); // keep this session signed in
  await disconnectUser(c.env, user.id);
  return c.body(null, 204);
});

// DELETE /api/auth/account
r.delete('/account', requireAuth, async (c) => {
  rateLimit(c, 'sensitive', 10, 'Too many attempts, please try again later');
  const { password } = await body(c, deleteAccountSchema);
  const user = c.get('user');
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new HttpError(401, 'Password is incorrect');
  }
  // Exactly one owner must exist, so the owner transfers ownership (POST /api/admin/owner/transfer) before deleting.
  if (user.role === 'owner') throw new HttpError(400, 'Transfer ownership before deleting your account');
  const uid = user.id;
  const db = c.env.DB;
  // Hidden and locked now, erased after HOLD_DAYS (account-holds.ts).
  const { statements, chats: memberOf } = await holdAccountStatements(c.env, uid, { source: 'self' });
  await batch(db, statements);
  await disconnectUser(c.env, uid);

  // Tell the remaining members of each surviving conversation to refetch it (bounded cost, after the response).
  if (memberOf.length) later(c, emitConversationRefresh(c.env, memberOf));

  clearSession(c);
  return c.body(null, 204);
});

export default r;
