import { Hono } from 'hono';
import type { AppEnv } from './env';
import { HttpError, tokenFromRequest } from './http';
import { verifyToken, parseCookie, COOKIE_NAME } from './security';
import { first } from './db';
import { hub } from './hub';
import { getSetting } from './settings';
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import conversationRoutes from './routes/conversations';
import messageRoutes from './routes/messages';
import uploadRoutes, { serveUpload } from './routes/uploads';
import featureRoutes from './routes/features';
import adminRoutes from './routes/admin';
import { EMBEDDED } from './embedded-assets';

export { ChatHub } from './hub';

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, ...(err.extra ?? {}) }, err.status as any);
  console.error(err);
  return c.json({ error: 'Internal server error' }, 500);
});

// Same security headers the Node server set via helmet (minus CSP, which the SPA doesn't define yet).
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'SAMEORIGIN');
});

app.get('/api/health', (c) => c.json({ ok: true, runtime: 'cloudflare-workers' }));
app.get('/api/meta', async (c) => {
  const [announcement, registrationOpen, enabled] = await Promise.all([
    getSetting(c.env, 'announcement'), getSetting(c.env, 'registration_open'), getSetting(c.env, 'moderation_enabled'),
  ]);
  return c.json({ announcement: announcement || '', registrationOpen: registrationOpen !== false, moderationEnabled: !!enabled, realtime: 'ws' });
});

app.route('/api/auth', authRoutes);
app.route('/api/users', userRoutes);
app.route('/api/conversations/:id/messages', messageRoutes);
app.route('/api/conversations', conversationRoutes);
app.route('/api/uploads', uploadRoutes);
app.route('/api/admin', adminRoutes);
app.route('/', featureRoutes); // full /api/... paths (pins, polls, forward, blocks, prefs)
app.get('/uploads/:key', serveUpload);
app.all('/api/*', () => { throw new HttpError(404, 'Not found'); });

// Realtime: authenticate here, then hand the socket to the ChatHub Durable Object.
app.get('/ws', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected websocket');
  const token = tokenFromRequest(c) || parseCookie(c.req.header('cookie'))[COOKIE_NAME] || c.req.query('token') || '';
  const payload = await verifyToken(c.env, token);
  const user = payload ? await first<any>(c.env.DB, 'SELECT id, role, token_version, banned_at FROM users WHERE id = ?', payload.sub) : null;
  if (!user || user.banned_at || payload!.tv !== (user.token_version ?? 0)) return c.text('unauthorized', 401);
  const req = new Request(c.req.raw);
  req.headers.set('x-user-id', String(user.id));
  req.headers.set('x-user-admin', user.role === 'admin' ? '1' : '0');
  return hub(c.env).fetch(req);
});

// Static client. Normally served by the Workers Static Assets binding (never reaches this code). When deployed
// without it (see scripts/embed-client.mjs), serve the embedded build with SPA fallback to index.html.
const decoded = new Map<string, Uint8Array>();
app.get('*', (c) => {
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

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<AppEnv['Bindings']>;
