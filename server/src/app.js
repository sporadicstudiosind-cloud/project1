import voiceRouter from './routes/voice.js';
import { voiceConfigured } from './voice.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { HttpError, requireAuth, tokenFromReq } from './middleware.js';
import { verifyToken, tokenMatchesUser } from './security.js';
import { getSetting, getRegistrationMode, activeAnnouncement, getPublicNotice } from './settings.js';
import { isSiteAdmin } from './permissions.js';
import authRouter from './routes/auth.js';
import usersRouter from './routes/users.js';
import conversationsRouter from './routes/conversations.js';
import groupsRouter from './routes/groups.js';
import messagesRouter from './routes/messages.js';
import uploadsRouter from './routes/uploads.js';
import featuresRouter from './routes/features.js';
import referralsRouter from './routes/referrals.js';
import lootRouter from './routes/loot.js';
import adminRouter from './routes/admin.js';
import graphRouter from './routes/graph.js'; // ---- graph ----
import adminConversationsRouter from './routes/admin-conversations.js';
import deletedMessagesRouter from './routes/deleted-messages.js'; // ---- deleted retention ----
import gifsRouter from './routes/gifs.js';
import pushRouter from './routes/push.js';
import emojiRouter from './routes/emoji.js'; // ---- emoji ----
import { vapidConfig } from './push.js';
import { gifsEnabled } from './gifs.js';
import scheduleRouter from './schedule.js'; // ---- schedule ----
import { defaultTheme } from './themes.js';
import { anyProviderConfigured, configuredProviderLabels } from './ai-providers.js';
import themesRouter from './routes/themes.js';
import suggestionsRouter from './routes/suggestions.js'; // ---- algo ----
import { announcementsRouter, announcementsAdminRouter } from './routes/announcements.js'; // ---- announcements ----

const here = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(here, '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MAINTENANCE_DEFAULT = 'SillyChat is down for maintenance. Please try again soon.';

/**
 * While maintenance_mode is on, authenticated non-admin API requests get 503 {error, maintenance:true}.
 * Sign-in/out, /api/meta and /api/health stay open so the client can render the maintenance screen.
 * Unauthenticated requests pass through and are answered by the route (401) as usual.
 * Mounted under /api, so req.path is relative to /api (e.g. '/auth/login', '/meta').
 */
export function maintenanceGate(req, res, next) {
  if (!getSetting('maintenance_mode')) return next();
  if (req.path === '/meta' || req.path === '/health' || req.path.startsWith('/auth/')) return next();
  const payload = verifyToken(tokenFromReq(req) || '');
  const user = payload ? db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub) : undefined;
  if (!user || !tokenMatchesUser(payload, user)) return next();
  if (isSiteAdmin(user)) return next();
  res.status(503).json({ error: getSetting('maintenance_message') || MAINTENANCE_DEFAULT, maintenance: true });
}

export function createApp({ io } = {}) {
  const app = express();
  if (io) app.set('io', io);
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-origin' } }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/meta', (_req, res) => {
    const registrationMode = getRegistrationMode();
    res.json({
      appName: getSetting('app_name') || 'SillyChat',
      accentColor: getSetting('accent_color') || '',
      welcomeMessage: getSetting('welcome_message') || '',
      maintenance: { on: !!getSetting('maintenance_mode'), message: getSetting('maintenance_message') || '' },
      registrationMode,
      registrationOpen: registrationMode !== 'closed',
      allowUsernameChange: getSetting('allow_username_change') !== false,
      defaultTheme: defaultTheme(),
      voiceRetentionHours: Number(getSetting('voice_retention_hours')) || 0, // ---- media ----
      // Only inside the announcement's schedule window (null bounds are open-ended).
      announcement: activeAnnouncement(),
      moderationEnabled: !!getSetting('moderation_enabled') && anyProviderConfigured(),
      aiProviders: getSetting('moderation_enabled') ? configuredProviderLabels() : [],
      gifsEnabled: gifsEnabled(),
      callsEnabled: voiceConfigured(),
      pushEnabled: !!vapidConfig('https://localhost'),
    });
  });
  // ---- public notice ---- no auth and no D1 work beyond the in-memory copy; mounted before the maintenance gate.
  app.get('/api/public/notice', (_req, res) => { res.set('Cache-Control', 'public, max-age=30'); res.json(getPublicNotice()); });
  app.use('/api', maintenanceGate);
  app.use(scheduleRouter); // ---- schedule ---- full paths: /api/conversations/:id/scheduled, /api/scheduled
  app.use('/api/auth', authRouter);
  app.use('/api/themes', themesRouter);
  app.use('/api/announcements', announcementsRouter); // ---- announcements ----
  app.use('/api/users', usersRouter);
  app.use('/api', suggestionsRouter); // ---- algo ---- /conversations/:id/top, /conversations/:id/messages/:mid/vote
  app.use('/api/conversations/:id/messages', messagesRouter);
  app.use(groupsRouter); // group invite links + goals
  app.use('/api/conversations', conversationsRouter);
  app.use('/api/push', pushRouter);
  app.use('/api/uploads', uploadsRouter);
  app.use(emojiRouter); // ---- emoji ---- (GET /api/emoji, POST/DELETE /api/admin/emoji; before the admin router)
  app.use('/api/admin/conversations', adminConversationsRouter); // list filters + detail view; unmatched paths fall through to adminRouter
  app.use('/api/admin/messages', deletedMessagesRouter); // ---- deleted retention ---- GET /:id/deleted; the rest falls through
  app.use('/api/admin/graph', graphRouter); // ---- graph ---- social graph (view_user_graph)
  app.use('/api/admin/announcements', announcementsAdminRouter); // ---- announcements ---- broadcast only
  app.use('/api/admin', adminRouter);
  app.get('/api/home/feed', requireAuth, (_req, res) => res.json({ general: { conversationId: null, items: [] }, happening: [], photos: [] })); // Worker only (worker/src/routes/home.ts)
  app.use(lootRouter); // items + market: /api/loot
  app.use(referralsRouter); // member invites + credits: /api/referrals
  app.use(voiceRouter);
  app.use(featuresRouter);
  app.use(gifsRouter);
  // User uploads are untrusted: sandbox them (no script, no same-origin access) and force download for
  // anything that isn't inert media, so a mislabelled file can never run as a page on our origin.
  const INLINE_OK = /\.(png|jpe?g|gif|webp|avif|bmp|ico|mp4|webm|mov|mp3|wav|ogg|m4a|txt|pdf)$/i;
  app.use('/uploads', express.static(UPLOAD_DIR, {
    maxAge: '7d',
    setHeaders: (res, filePath) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (!INLINE_OK.test(filePath)) res.setHeader('Content-Disposition', 'attachment');
    },
  }));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  const dist = path.join(here, '..', '..', 'client', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^(?!\/(api|uploads|socket\.io)\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    if (status >= 500) console.error(err);
    const body = { error: status >= 500 ? 'Internal server error' : err.message };
    if (status < 500 && err.permission) body.permission = err.permission;
    if (status < 500 && typeof err.code === 'string' && err.code.startsWith('name_')) body.code = err.code; // name holds/locks
    if (status === 429 && err.retryAfter != null) {
      body.retryAfter = err.retryAfter;
      res.set('Retry-After', String(err.retryAfter));
    }
    if (status === 429 && typeof err.reason === 'string') body.reason = err.reason; // ---- algo ---- 'rate_limited' | 'duplicate'
    if (status === 403 && err.deviceBlocked) body.deviceBlocked = true; // ---- device ban ----
    res.status(status).json(body);
  });
  return app;
}
