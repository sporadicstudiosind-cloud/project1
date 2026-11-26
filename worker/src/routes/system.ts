import { permissionsFor } from '../settings';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all as dbAll, first as dbFirst } from '../db';
import { HttpError, body, requireAuth } from '../http';
import { audit } from '../settings';
import { isSiteAdmin } from '../permissions';
import { loadAi, providerStatus } from '../ai-providers';
import { hub } from '../hub';
import { storageDriver } from '../storage';

// Admin+ (owner or admin) storage and system view. Port of server/src/routes/system.js: same JSON on both backends
// (Cloudflare-only fields are null on Node, Node-only fields are null here). Never returns a secret: only booleans,
// counts and sizes. D1 budget: <= ~8 statements per request, all aggregates, no per-row loops.

const r = new Hono<AppEnv>();
r.use('*', requireAuth);
r.use('*', async (c, next) => {
  // Who can see it is the owner's choice (Roles & permissions → view_system); admins by default.
  if (!(await permissionsFor(c.env, c.get('user').role)).includes('view_system')) throw new HttpError(403, 'You do not have permission to see the system view');
  await next();
});

type Row = Record<string, any>;
const num = (v: unknown) => Number(v ?? 0);
const DB_LIMIT_BYTES = 500 * 1024 * 1024;
const TABLES = ['users', 'messages', 'reactions', 'conversations', 'conversation_members', 'moderation_flags', 'audit_log', 'files',
  'message_edits', 'push_subscriptions', 'scheduled_messages', 'custom_emoji', 'message_mentions'];
const KINDS = ['photos', 'voice', 'avatars', 'groupPhotos', 'emoji', 'other'] as const;
type Kind = (typeof KINDS)[number];
type Entry = { key: string; type: string; size: number; createdAt: number };

// ---------- shared shaping (identical in system.js) ----------

function shapeFiles(entries: Entry[], refs: Map<string, Kind>) {
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { count: 0, bytes: 0 }])) as Record<Kind, { count: number; bytes: number }>;
  const kindOf = (e: Entry): Kind => refs.get(`/uploads/${e.key}`)
    ?? (/^image\//.test(e.type) ? 'photos' : /^audio\//.test(e.type) ? 'voice' : 'other');
  let bytes = 0;
  const kinded = entries.map((e) => ({ ...e, kind: kindOf(e) }));
  for (const e of kinded) { byKind[e.kind].count++; byKind[e.kind].bytes += e.size; bytes += e.size; }
  const largest = kinded.sort((a, b) => b.size - a.size || (a.key < b.key ? -1 : 1)).slice(0, 10);
  return { count: entries.length, bytes, byKind, largest };
}
const finishLargest = (largest: (Entry & { kind: Kind })[], who: Map<string, string>) => largest.map((e) => ({
  id: e.key, name: e.key, url: `/uploads/${e.key}`, type: e.type, bytes: e.size, createdAt: e.createdAt, kind: e.kind, uploaderName: who.get(`/uploads/${e.key}`) ?? null,
}));

const REFS_SQL = `SELECT avatar_url AS url, 'avatars' AS kind FROM users WHERE avatar_url LIKE '/uploads/%'
  UNION ALL SELECT avatar_url, 'groupPhotos' FROM conversations WHERE avatar_url LIKE '/uploads/%'
  UNION ALL SELECT url, 'emoji' FROM custom_emoji WHERE url LIKE '/uploads/%'`;
const WHO_SQL = `SELECT url, name FROM (
  SELECT m.attachment_url AS url, u.display_name AS name FROM messages m JOIN users u ON u.id = m.user_id WHERE m.attachment_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT avatar_url, display_name FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT c.avatar_url, u.display_name FROM conversations c JOIN users u ON u.id = c.created_by WHERE c.avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT e.url, u.display_name FROM custom_emoji e JOIN users u ON u.id = e.created_by WHERE e.url IN (SELECT value FROM json_each(?1)))`;

const LIMITS = {
  plan: 'Cloudflare free plan (reference)', dashboardUrl: 'https://dash.cloudflare.com/',
  items: [
    { name: 'Workers requests', limit: '100,000 / day', note: 'Resets 00:00 UTC' },
    { name: 'Workers CPU time', limit: '10 ms / request', note: 'CPU time, not wall-clock time' },
    { name: 'D1 rows read', limit: '5,000,000 / day', note: 'Enforced; resets 00:00 UTC' },
    { name: 'D1 rows written', limit: '100,000 / day', note: 'Enforced; resets 00:00 UTC' },
    { name: 'D1 database size', limit: '500 MB each', note: '5 GB total per account' },
    { name: 'Durable Objects', limit: 'Free tier, SQLite-backed', note: 'Daily request and duration allowances apply' },
    { name: 'Workers AI', limit: '10,000 neurons / day', note: 'Resets 00:00 UTC' },
  ],
};

// ---------- routes ----------

r.get('/storage', async (c) => {
  const env = c.env;
  const db = env.DB;
  const driver = storageDriver(env);
  const [probe, have, ai] = await Promise.all([
    db.prepare('SELECT 1').all(), // D1 reports the database size on every result's meta
    dbAll<Row>(db, "SELECT name FROM sqlite_master WHERE type = 'table'"),
    loadAi(env),
  ]);
  const sizeBytes = num((probe.meta as any)?.size_after);
  const haveSet = new Set(have.map((t) => t.name));
  const names = TABLES.filter((t) => haveSet.has(t));
  const measured = driver === 'd1' && haveSet.has('files');
  const [counts, rows, refRows] = await Promise.all([
    names.length ? dbFirst<Row>(db, `SELECT ${names.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`) : Promise.resolve({}),
    measured ? dbAll<Row>(db, 'SELECT key, content_type, size, created_at FROM files') : Promise.resolve([]),
    measured ? dbAll<Row>(db, REFS_SQL) : Promise.resolve([]),
  ]);
  const entries: Entry[] = rows.map((f) => ({ key: String(f.key), type: f.content_type || 'application/octet-stream', size: num(f.size), createdAt: num(f.created_at) }));
  const f = shapeFiles(entries, new Map(refRows.map((x) => [x.url as string, x.kind as Kind])));
  const who = f.largest.length
    ? new Map((await dbAll<Row>(db, WHO_SQL, JSON.stringify(f.largest.map((e) => `/uploads/${e.key}`)))).map((x) => [x.url as string, x.name as string]))
    : new Map<string, string>();
  return c.json({
    driver,
    database: { sizeBytes, limitBytes: DB_LIMIT_BYTES, percent: Math.round((sizeBytes / DB_LIMIT_BYTES) * 10000) / 100 },
    tables: names.map((name) => ({ name, rows: num((counts as Row)?.[name]) })),
    // R2 / S3 objects are not listed (that would cost operations): `measured: false` means "not counted here".
    files: { measured, count: f.count, bytes: f.bytes, byKind: f.byKind, largest: finishLargest(f.largest, who) },
    retention: { voiceRetentionHours: Number(ai.s.voice_retention_hours) || 0 },
  });
});

r.get('/status', async (c) => {
  const env = c.env;
  const [ai, jobs, stats] = await Promise.all([
    loadAi(env),
    dbFirst<Row>(env.DB, `SELECT
      (SELECT COUNT(*) FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL) AS pending,
      (SELECT COUNT(*) FROM scheduled_messages) AS sched, (SELECT MIN(send_at) FROM scheduled_messages) AS next_sched`),
    hub(env).stats().catch(() => null),
  ]);
  const providers = providerStatus(env, ai).providers as Record<string, any>;
  const meta = env.CF_VERSION_METADATA;
  const ts = meta?.timestamp ? Date.parse(meta.timestamp) : NaN;
  const klipy = String(ai.s.klipy_api_key || env.KLIPY_API_KEY || '').trim() !== '';
  return c.json({
    runtime: 'workers',
    deploy: {
      versionId: meta?.id ?? null, versionTag: meta?.tag || null, deployedAt: Number.isFinite(ts) ? ts : null,
      version: null, startedAt: null, nodeVersion: null, uptimeSec: null, memory: null,
    },
    realtime: {
      connections: stats?.connections ?? 0, onlineUsers: stats?.onlineUsers ?? 0, staffSockets: stats?.staffSockets ?? 0,
      pendingReceipts: stats?.pendingReceipts ?? null, hubStartedAt: stats?.hubStartedAt ?? null,
    },
    jobs: {
      moderationBacklog: num(jobs?.pending), scheduledPending: num(jobs?.sched), nextScheduledAt: jobs?.next_sched == null ? null : num(jobs.next_sched),
      voiceRetentionHours: Number(ai.s.voice_retention_hours) || 0, nextAlarmAt: stats?.nextAlarmAt ?? null,
    },
    services: {
      aiProviders: Object.entries(providers).map(([name, v]) => ({
        name, label: v.label, configured: !!v.configured, available: !!v.available, reason: v.unavailableReason ?? null,
        usedToday: num(v.usedToday), dailyLimit: num(v.dailyLimit),
      })),
      push: !!(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim()), gifs: klipy, workersAiBinding: !!env.AI, storageDriver: storageDriver(env),
      maintenance: ai.s.maintenance_mode === true,
    },
    limits: LIMITS,
  });
});

// ---------- wake ----------

const WAKE_LIMIT = 6, WAKE_WINDOW_MS = 60_000;
/** Best-effort per-isolate fixed window (Workers have no shared memory). */
const wakeHits = new Map<number, { n: number; reset: number }>();
function wakeLimit(userId: number) {
  const t = Date.now();
  let e = wakeHits.get(userId);
  if (!e || e.reset <= t) {
    if (wakeHits.size > 1000) for (const [k, v] of wakeHits) if (v.reset <= t) wakeHits.delete(k);
    e = { n: 0, reset: t + WAKE_WINDOW_MS };
    wakeHits.set(userId, e);
  }
  if (++e.n > WAKE_LIMIT) throw new HttpError(429, 'Too many wake requests, try again in a minute');
}

const wakeSchema = z.object({ job: z.enum(['moderation', 'scheduled', 'voice']) });
r.post('/wake', async (c) => {
  const { job } = await body(c, wakeSchema);
  const user = c.get('user');
  wakeLimit(user.id);
  const h = hub(c.env);
  if (job === 'moderation') await h.scheduleModeration(0);
  else if (job === 'scheduled') await h.scheduleSend(Date.now());
  else await h.wakeVoice(true);
  await audit(c.env, user.id, 'system.wake', 'system', null, { job });
  return c.json({ ok: true, job });
});

export default r;
