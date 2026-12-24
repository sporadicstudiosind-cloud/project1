import { setApprovalApp } from './approvals';
import voiceRoutes from './routes/voice';
import { voiceConfigured } from './voice';
import { Hono } from 'hono';
import type { AppEnv, Env } from './env';
import { HttpError, tokenFromRequest, later, type Ctx } from './http';
import { verifyToken, parseCookie, COOKIE_NAME } from './security';
import { first, all } from './db';
import { hub } from './hub';
import { configuredProviderLabels } from './ai-providers';
import { getAllSettings, announcementWindowOpen, maintenanceOf, permissionsFor } from './settings';
import { isSiteAdmin } from './permissions';
import { crCol } from './custom-roles';
import { bannedDevice, requestDeviceIds, noteBlockedAttempt, DEVICE_BANNED_MESSAGE, DEVICE_COOKIE } from './devices'; // ---- device ban ----
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import groupRoutes from './routes/groups';
import conversationRoutes from './routes/conversations';
import messageRoutes from './routes/messages';
import uploadRoutes, { serveUpload } from './routes/uploads';
import featureRoutes from './routes/features';
import referralRoutes from './routes/referrals';
import lootRoutes from './routes/loot';
import gifRoutes from './routes/gifs';
import homeRoutes from './routes/home';
import pushRoutes from './routes/push';
import { vapidConfig } from './push';
import adminRoutes from './routes/admin';
import graphRoutes from './routes/graph'; // ---- graph ----
import adminConversationRoutes from './routes/admin-conversations';
import deletedMessageRoutes from './routes/deleted-messages'; // ---- deleted retention ----
import scheduleRoutes from './schedule'; // ---- schedule ----
import emojiRoutes from './routes/emoji'; // ---- emoji ----
import { EMBEDDED } from './embedded-assets';
import { THEME_IDS } from './themes';
import themeRoutes from './routes/themes';
import suggestionRoutes from './routes/suggestions'; // ---- algo ----
import adminXRoutes from './routes/admin-x'; // ---- 1.5 admin ----
import { siteGate, markDbLimit, restingPageFor, getSite } from './site-control'; // ---- 1.5 site control ----
import announcementRoutes, { announcementAdminRoutes } from './routes/announcements'; // ---- announcements ----

export { ChatHub } from './hub';

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, ...(err.extra ?? {}) }, err.status as any);
  console.error(err);
  const msg = String((err as Error)?.message ?? '') + String((err as any)?.cause?.message ?? '');
  if (/daily row (read|write) limit|exceeded D1/i.test(msg)) {
    markDbLimit(); // ---- 1.5 resting ---- later requests short-circuit until the quota resets
    return c.json({ error: "SillyChat hit its free daily database limit and is paused until 7:03 PM Eastern. Sorry! Try again then." }, 503);
  }
  return c.json({ error: 'Internal server error' }, 500);
});

// Same security headers the Node server set via helmet (minus CSP, which the SPA doesn't define yet).
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'SAMEORIGIN');
});

// ---- public notice ----------------------------------------------------------------------------------------------
// The login-page notice comes from the ChatHub's own storage, never D1, so it still shows while the D1 quota is spent.
// Mounted before the maintenance gate below, which reads D1. No auth, no D1: the whole route is one DO read.
app.get('/api/public/notice', async (c) => {
  c.header('Cache-Control', 'public, max-age=30');
  try {
    return c.json(await hub(c.env).getPublicNotice());
  } catch (err) {
    console.warn('[public-notice] read failed', (err as Error)?.message);
    return c.json({ text: '', on: false });
  }
});

// ---- maintenance -------------------------------------------------------------------------------------------------
// While maintenance_mode is on, authenticated non-admin requests get 503 {error, maintenance:true}. Sign-in/out, /me,
// /api/meta and /api/health stay open so the client can show the maintenance screen. One settings query per check.
// Memoised for 10 s per isolate: this ran on every request (one row each). Switching maintenance on still takes
// effect within seconds everywhere.
let maintMemo: { at: number; v: ReturnType<typeof maintenanceOf> } | null = null;
async function maintenanceState(env: Env) {
  if (maintMemo && Date.now() - maintMemo.at < 10_000) return maintMemo.v;
  const v = await maintenanceStateUncached(env);
  maintMemo = { at: Date.now(), v };
  return v;
}
async function maintenanceStateUncached(env: Env) {
  const rows = await all<{ key: string; value: string }>(env.DB,
    "SELECT key, value FROM settings WHERE key IN ('maintenance_mode', 'maintenance_message')");
  const s: Record<string, unknown> = { maintenance_mode: false, maintenance_message: '' };
  for (const r of rows) { try { s[r.key] = JSON.parse(r.value); } catch { s[r.key] = r.value; } }
  return maintenanceOf(s as any);
}

/** The user behind the request's token when the token is valid and the account is active, else null. */
async function sessionUser(c: Ctx) {
  const payload = await verifyToken(c.env, tokenFromRequest(c));
  if (!payload) return null;
  const u = await first<any>(c.env.DB, "SELECT id, CASE WHEN powers_frozen_at IS NOT NULL AND role != 'owner' THEN 'user' ELSE role END AS role, token_version, banned_at FROM users WHERE id = ?", payload.sub);
  if (!u || u.banned_at || payload.tv !== (u.token_version ?? 0)) return null;
  return u as { id: number; role: string };
}

app.use('/api/*', siteGate); // ---- 1.5 site control ---- resting mode + kill switches (cached config, no D1 in the common case)
const MAINTENANCE_OPEN = (path: string) => path.startsWith('/api/auth/') || path === '/api/meta' || path === '/api/health';
app.use('/api/*', async (c, next) => {
  if (MAINTENANCE_OPEN(new URL(c.req.url).pathname)) return next();
  const m = await maintenanceState(c.env);
  if (!m.on) return next();
  const user = await sessionUser(c);
  // Signed-out callers fall through to the normal 401; signed-in users below admin (users and mods) are held at the
  // maintenance screen. The owner and admins keep working.
  if (user && !isSiteAdmin(user.role)) throw new HttpError(503, m.message, { maintenance: true });
  return next();
});

app.get('/api/health', (c) => c.json({ ok: true, runtime: 'cloudflare-workers' }));
app.get('/api/meta', async (c) => {
  const s = await getAllSettings(c.env);
  return c.json({
    // The announcement is only served inside its scheduled window (null bounds are open).
    announcement: s.announcement && announcementWindowOpen(s) ? s.announcement : '',
    registrationOpen: s.registration_mode !== 'closed', // 'invite' still shows the sign-up form (with a code field)
    registrationMode: s.registration_mode,
    allowUsernameChange: s.allow_username_change !== false,
    defaultTheme: THEME_IDS.includes(s.default_theme) ? s.default_theme : 'bubblegum',
    voiceRetentionHours: Number(s.voice_retention_hours) || 0, // ---- media ----
    moderationEnabled: !!s.moderation_enabled,
    aiProviders: s.moderation_enabled ? configuredProviderLabels(c.env, s) : [],
    // GIFs need the feature on AND a KLIPY key (admin-set or the KLIPY_API_KEY secret).
    gifsEnabled: s.gifs_enabled !== false && !!(s.klipy_api_key || c.env.KLIPY_API_KEY),
    appName: s.app_name,
    accentColor: s.accent_color ?? '',
    welcomeMessage: s.welcome_message ?? '',
    maintenance: maintenanceOf(s),
    realtime: 'ws',
    callsEnabled: voiceConfigured(c.env) && !(await getSite(c.env)).killSwitches.calls,
    pushEnabled: !!vapidConfig(c.env, new URL(c.req.url).origin),
  });
});

app.route('/api/auth', authRoutes);
app.route('/api/themes', themeRoutes);
app.route('/api/announcements', announcementRoutes); // ---- announcements ----
app.route('/api/users', userRoutes);
app.route('/', suggestionRoutes); // ---- algo ---- full paths: /api/conversations/:id/top, .../messages/:mid/vote (before messages)
app.route('/api/conversations/:id/messages', messageRoutes);
app.route('/', groupRoutes); // group invite links + goals: /api/conversations/:id/{crew,invite}, /api/group-invites/:code
app.route('/api/conversations', conversationRoutes);
app.route('/api/push', pushRoutes);
app.route('/', voiceRoutes);
app.route('/api/uploads', uploadRoutes);
app.route('/', emojiRoutes); // ---- emoji ---- GET /api/emoji, POST/DELETE /api/admin/emoji (before the admin router)
app.route('/api/admin/conversations', adminConversationRoutes); // list filters + detail view; unmatched paths fall through
app.route('/api/admin/messages', deletedMessageRoutes); // ---- deleted retention ---- GET /:id/deleted; the rest falls through
app.route('/api/admin/graph', graphRoutes); // ---- graph ---- social graph (view_user_graph)
app.route('/api/admin/announcements', announcementAdminRoutes); // ---- announcements ---- broadcast only; before the admin router
app.route('/api/admin/x', adminXRoutes); // ---- 1.5 admin ---- before the 1.4 admin router
app.route('/api/admin', adminRoutes);
app.route('/', scheduleRoutes); // ---- schedule ---- full paths: /api/conversations/:id/scheduled, /api/scheduled
app.route('/', homeRoutes); // Home blocks: /api/home/feed
app.route('/', lootRoutes); // items + market: /api/loot
app.route('/', referralRoutes); // member invites + credits: /api/referrals
app.route('/', featureRoutes); // full /api/... paths (pins, polls, forward, blocks, prefs)
app.route('/', gifRoutes); // full /api/gifs/... paths (KLIPY search, trending)
app.get('/uploads/:key', serveUpload);
app.all('/api/*', () => { throw new HttpError(404, 'Not found'); });

// Realtime: authenticate here, then hand the socket to the ChatHub Durable Object.
app.get('/ws', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected websocket');
  const token = tokenFromRequest(c) || parseCookie(c.req.header('cookie'))[COOKIE_NAME] || c.req.query('token') || '';
  const payload = await verifyToken(c.env, token);
  const user = payload ? await first<any>(c.env.DB, `SELECT u.id, u.role, u.token_version, u.banned_at, u.powers_frozen_at, ${crCol('u')} FROM users u WHERE u.id = ?`, payload.sub) : null;
  if (!user || user.banned_at || payload!.tv !== (user.token_version ?? 0)) return c.text('unauthorized', 401);
  // ---- device ban ---- (cached per isolate, see devices.ts)
  const devBan = await bannedDevice(c.env.DB, [parseCookie(c.req.header('cookie'))[DEVICE_COOKIE], ...requestDeviceIds(c)]);
  if (devBan) {
    const p = noteBlockedAttempt(c.env.DB, devBan, 'socket', user.id);
    if (p) later(c, p);
    return c.json({ error: DEVICE_BANNED_MESSAGE, deviceBlocked: true }, 403);
  }
  if (!isSiteAdmin(user.role) || user.powers_frozen_at) {
    const m = await maintenanceState(c.env);
    if (m.on) return c.json({ error: m.message, maintenance: true }, 503);
  }
  // Staff sockets (the `staff` attachment flag) receive moderation events: users who hold review_flags (base or custom role).
  const staff = (await permissionsFor(c.env, user)).includes('review_flags');
  const req = new Request(c.req.raw);
  req.headers.set('x-user-id', String(user.id));
  req.headers.set('x-user-staff', staff ? '1' : '0');
  return hub(c.env).fetch(req);
});

// Static client. Normally served by the Workers Static Assets binding (never reaches this code). When deployed
// without it (see scripts/embed-client.mjs), serve the embedded build with SPA fallback to index.html.
const decoded = new Map<string, Uint8Array>();
app.get('*', async (c) => {
  const resting = await restingPageFor(c); // ---- 1.5 resting ---- static resting page while resting
  if (resting) return resting;
  if (c.env.ASSETS) return c.env.ASSETS.fetch(c.req.raw);
  const path = new URL(c.req.url).pathname;
  const key = EMBEDDED[path] ? path : '/index.html';
  const file = EMBEDDED[key];
  if (!file) return c.text('Not found', 404);
  if (!decoded.has(key)) decoded.set(key, Uint8Array.from(atob(file.b64), (ch) => ch.charCodeAt(0)));
  const immutable = key.startsWith('/assets/');
  return new Response(decoded.get(key), {
    headers: {
      'content-type': file.type,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    },
  });
});

setApprovalApp(app.fetch as any); // approved staff requests run through the whole app

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<AppEnv['Bindings']>;
