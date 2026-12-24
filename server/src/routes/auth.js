import crypto from 'node:crypto';
import { Router } from 'express';
import { invalidateCustomRoles } from '../custom-roles.js';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { db, tx, now, joinGlobalConversation, globalConversationId } from '../db.js';
import { emitMessageToMembers } from '../serialize.js';
import { hashPassword, verifyPassword, signToken, COOKIE_NAME, cookieOptions } from '../security.js';
import { toMe, serializeConversation } from '../serialize.js';
import { getRegistrationMode } from '../settings.js';
import { emitToUser } from '../socket.js';
import { requireAuth, validate, HttpError } from '../middleware.js';
import { latestAnnouncementId } from './announcements.js'; // ---- announcements ----
import { audit } from '../settings.js';
import { assertNameAllowed } from '../name-holds.js';
import { ensureDevice, linkDevice, blockingAccountFor, DEVICE_BLOCKED_MESSAGE } from '../devices.js';
import { eraseAccount, kickAccountPurge } from '../account-purge.js'; // ---- account purge ----
import { bannedDevice, requestDeviceIds, noteBlockedAttempt, DEVICE_BANNED_MESSAGE } from '../devices.js'; // ---- device ban ----

import { recordReferral } from '../referrals.js';

const router = Router();

const AVATAR_PALETTE = [
  '#dc2626', '#f97316', '#eab308', '#22c55e', '#14b8a6',
  '#3b82f6', '#4f46e5', '#9333ea', '#ec4899', '#64748b',
];

/** Usernames: 3-24 letters, digits or underscores (shared by register, admin edits and self-service changes). */
export const usernameSchema = z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/, 'must be 3-24 letters, digits or underscores');

const registerSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(40).optional(),
  avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), // the colour picked while signing up
  ref: z.string().trim().toLowerCase().max(16).optional(), // a member's invite link code; a bad one is ignored
  inviteCode: z.string().trim().max(64).optional(), // required when registration_mode is 'invite' (not for the first user)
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

// Lazily computed hash used to keep unknown-user logins on the same scrypt path as real ones.
let dummyHash = null;
async function getDummyHash() {
  dummyHash ??= await hashPassword(crypto.randomBytes(16).toString('hex'));
  return dummyHash;
}

function setSession(res, userId) {
  const tv = db.prepare('SELECT token_version FROM users WHERE id = ?').get(userId)?.token_version ?? 0;
  res.cookie(COOKIE_NAME, signToken(userId, tv), cookieOptions);
}
function clearSession(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: cookieOptions.httpOnly,
    sameSite: cookieOptions.sameSite,
    secure: cookieOptions.secure,
    path: cookieOptions.path,
  });
}

const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Too many attempts, please try again later' },
});

// Roomier than sensitiveLimiter: a whole school or household can share one IP.
const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Too many sign-ups from this network, please try again in 15 minutes' },
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Too many login attempts, please try again later' },
});

/**
 * Spends one use of an invite, atomically (a single conditional UPDATE). Runs inside the registration transaction,
 * so a failed signup (e.g. a taken username) gives the use back.
 */
function consumeInvite(code) {
  const ok = !!code && db.prepare(`UPDATE invites SET uses = uses + 1
    WHERE code = ? AND (expires_at IS NULL OR expires_at > ?) AND (max_uses IS NULL OR uses < max_uses)`)
    .run(code, now()).changes === 1;
  if (!ok) throw new HttpError(403, 'Invalid or expired invite code');
}

// GET /api/auth/handle/:name -> { free, suggestion? }, asked while someone types a handle on the sign-up screen.
router.get('/handle/:name', (req, res) => {
  const { name } = req.params;
  if (!usernameSchema.safeParse(name).success) return res.json({ free: false, suggestion: null });
  const has = db.prepare('SELECT 1 FROM users WHERE username = ?');
  if (!has.get(name)) return res.json({ free: true, suggestion: null });
  const stem = name.slice(0, 20).replace(/_+$/, '');
  const tries = Array.from({ length: 5 }, () => `${stem}${10 + crypto.randomInt(990)}`);
  return res.json({ free: false, suggestion: tries.find((t) => !has.get(t)) ?? null });
});

// POST /api/auth/register
// registration_mode: 'open' (anyone), 'invite' (needs a valid inviteCode), 'closed' (403). The first account is always allowed.
router.post('/register', registerLimiter, validate(registerSchema), async (req, res) => {
  const { username, password, displayName, inviteCode, ref, avatarColor: picked } = req.body;
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    throw new HttpError(409, 'Username is already taken');
  }
  const isFirst = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
  if (!isFirst && getRegistrationMode() === 'closed') throw new HttpError(403, 'Registration is currently closed');
  // Device bans: no new accounts from a device while an account used on it is banned or suspended.
  const deviceId = ensureDevice(req, res);
  // ---- device ban ---- (owner blocked this device outright)
  const devBan = bannedDevice([deviceId, ...requestDeviceIds(req)]);
  if (devBan) {
    noteBlockedAttempt(devBan, 'register', null, { username });
    throw new HttpError(403, DEVICE_BANNED_MESSAGE, { deviceBlocked: true });
  }
  const blocker = blockingAccountFor(deviceId);
  if (blocker != null) {
    audit(null, 'device.signup_blocked', 'user', blocker, { username });
    throw new HttpError(403, DEVICE_BLOCKED_MESSAGE);
  }
  await assertNameAllowed(username, displayName ?? username); // ---- name holds ---- 400 "Pick a different name"
  const passwordHash = await hashPassword(password);
  const avatarColor = picked?.toLowerCase() ?? AVATAR_PALETTE[crypto.randomInt(AVATAR_PALETTE.length)];
  let id;
  try {
    id = tx(() => {
      // First account ever created becomes the owner (decided inside the transaction to avoid races).
      const first = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
      // Re-read the mode inside the transaction so a change made while hashing is respected.
      const mode = getRegistrationMode();
      if (!first && mode === 'closed') throw new HttpError(403, 'Registration is currently closed');
      if (!first && mode === 'invite') consumeInvite(inviteCode);
      const r = db.prepare(
        'INSERT INTO users (username, display_name, password_hash, avatar_color, created_at, role) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(username, displayName ?? username, passwordHash, avatarColor, now(), first ? 'owner' : 'user');
      const uid = Number(r.lastInsertRowid);
      joinGlobalConversation(uid);
      return uid;
    });
  } catch (e) {
    // Lost a race with another registration of the same username.
    if (/UNIQUE constraint failed/.test(e.message)) throw new HttpError(409, 'Username is already taken');
    throw e;
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  // "👋 Welcome {name}! Say hi" in #general (a system message authored by the newcomer), pushed to every member.
  const generalId = globalConversationId('general');
  if (generalId) {
    const t = now();
    const mid = Number(db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')")
      .run(generalId, id, `👋 Welcome ${user.display_name}! Say hi`, t).lastInsertRowid);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, generalId);
    emitMessageToMembers(req.app.get('io'), generalId, 'message:new', mid);
  }
  if (ref) {
    const inviter = recordReferral(ref, user, deviceId); // before linkDevice: it looks for earlier accounts
    if (inviter) emitToUser(req.app.get('io'), inviter.id, 'referral:update', { kind: 'joined', name: user.display_name });
  }
  linkDevice(deviceId, id);
  setSession(res, id);
  res.status(201).json({ user: toMe(user), latestAnnouncementId: latestAnnouncementId() }); // ---- announcements ----
});

// POST /api/auth/login
router.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const { username, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  // Always run one scrypt verification so unknown usernames are not distinguishable by timing.
  const ok = await verifyPassword(password, user ? user.password_hash : await getDummyHash());
  // ---- device ban ---- refused before anything else; a correct password still links the account (alt detection).
  const loginDevice = ensureDevice(req, res);
  const devBan = bannedDevice([loginDevice, ...requestDeviceIds(req)]);
  if (devBan) {
    if (user && ok) linkDevice(loginDevice, user.id);
    noteBlockedAttempt(devBan, 'login', user && ok ? user.id : null, { username });
    throw new HttpError(403, DEVICE_BANNED_MESSAGE, { deviceBlocked: true });
  }
  if (!user || !ok) throw new HttpError(401, 'Invalid username or password');
  // Linked even for a banned account (right password), so its device cannot then be used to sign up again.
  linkDevice(loginDevice, user.id);
  if (user.banned_at) return res.status(403).json({ error: 'This account has been banned', reason: user.ban_reason ?? '' });
  setSession(res, user.id);
  res.json({ user: toMe(user), latestAnnouncementId: latestAnnouncementId() }); // ---- announcements ----
});

// POST /api/auth/logout
router.post('/logout', (_req, res) => {
  clearSession(res);
  res.status(204).end();
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  linkDevice(ensureDevice(req, res), req.user.id); // session refresh (throttled to one write per device+user per day)
  res.json({ user: toMe(req.user), latestAnnouncementId: latestAnnouncementId() }); // ---- announcements ----
});

// POST /api/auth/change-password
router.post('/change-password', requireAuth, sensitiveLimiter, validate(changePasswordSchema), async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!(await verifyPassword(currentPassword, req.user.password_hash))) {
    throw new HttpError(401, 'Current password is incorrect');
  }
  db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
    .run(await hashPassword(newPassword), req.user.id);
  // Revoke every other session (their tokens carry the old version) but keep this one signed in.
  setSession(res, req.user.id);
  req.app.get('io')?.in('user:' + req.user.id).disconnectSockets(true);
  res.status(204).end();
});


// DELETE /api/auth/account
router.delete('/account', requireAuth, sensitiveLimiter, validate(deleteAccountSchema), async (req, res) => {
  if (!(await verifyPassword(req.body.password, req.user.password_hash))) {
    throw new HttpError(401, 'Password is incorrect');
  }
  const uid = req.user.id;
  // ---- account purge ---- everything the account owns (see account-purge.js); files go in chunks right after.
  const memberOf = eraseAccount(uid, { source: 'self' });
  kickAccountPurge();
  invalidateCustomRoles(); // their custom role assignments went with the cascade
  const io = req.app.get('io');
  if (io) {
    io.in('user:' + uid).disconnectSockets(true);
    for (const cid of memberOf) {
      const others = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(cid);
      for (const o of others) emitToUser(io, o.user_id, 'conversation:updated', serializeConversation(cid, o.user_id));
    }
  }
  clearSession(res);
  res.status(204).end();
});

export default router;
