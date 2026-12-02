import { permissionsFor, basePermissionsFor, getAllSettings } from '../settings';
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
import { purgeStatus } from '../account-purge'; // ---- account purge ----
import { query, type Ctx } from '../http';
import {
  LIST_KINDS, LIST_SORTS, PURGE_KINDS, summarize, fullInventory, listFiles, deleteFiles, purgeFiles, isUploadKey,
} from '../storage-admin';

// Admin+ (owner or admin) storage and system view. Port of server/src/routes/system.js: same JSON on both backends
// (Cloudflare-only fields are null on Node, Node-only fields are null here). Never returns a secret: only booleans,
// counts and sizes. D1 budget: <= ~8 statements per request, all aggregates, no per-row loops.

const r = new Hono<AppEnv>();
r.use('*', requireAuth);
r.use('*', async (c, next) => {
  // Who can see it is the owner's choice (Roles & permissions → view_system); admins by default.
  const user = c.get('user');
  const [perms, basePerms] = await Promise.all([permissionsFor(c.env, user), basePermissionsFor(c.env, user.role)]);
  if (!perms.includes('view_system')) throw new HttpError(403, 'You do not have permission to see the system view');
  c.set('perms', perms);
  c.set('basePerms', basePerms);
  await next();
});

type Row = Record<string, any>;
const num = (v: unknown) => Number(v ?? 0);
const DB_LIMIT_BYTES = 500 * 1024 * 1024;
const TABLES = ['users', 'messages', 'reactions', 'conversations', 'conversation_members', 'moderation_flags', 'audit_log', 'files',
  'message_edits', 'push_subscriptions', 'scheduled_messages', 'custom_emoji', 'message_mentions'];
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
  const [counts, inv] = await Promise.all([
    names.length ? dbFirst<Row>(db, `SELECT ${names.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`) : Promise.resolve({}),
    measured ? fullInventory(env) : Promise.resolve([]),
  ]);
  const f = summarize(inv);
  return c.json({
    driver,
    database: { sizeBytes, limitBytes: DB_LIMIT_BYTES, percent: Math.round((sizeBytes / DB_LIMIT_BYTES) * 10000) / 100 },
    tables: names.map((name) => ({ name, rows: num((counts as Row)?.[name]) })),
    // R2 / S3 objects are not listed (that would cost operations): `measured: false` means "not counted here".
    files: { measured, count: f.count, bytes: f.bytes, byKind: f.byKind },
    retention: { voiceRetentionHours: Number(ai.s.voice_retention_hours) || 0 },
  });
});

// ---- account purge ---- GET /account-purge (owner only): purge jobs, queued files, retroactive sweep progress.
r.get('/account-purge', async (c) => {
  if (c.get('user').role !== 'owner') throw new HttpError(403, 'Only the owner can see this');
  return c.json(await purgeStatus(c.env));
});

// D1 usage today (free tier: 5M rows read, 100k rows written per day, reset at 00:00 UTC), from Cloudflare's GraphQL
// analytics. Costs no D1 reads; one external call, cached 5 minutes per isolate.
const D1_READ_LIMIT = 5_000_000;
const D1_WRITE_LIMIT = 100_000;
let d1UsageCache: { at: number; body: unknown } | null = null;
r.get('/d1-usage', async (c) => {
  const s = await getAllSettings(c.env);
  const token = s.cf_analytics_token;
  const base = { readLimit: D1_READ_LIMIT, writeLimit: D1_WRITE_LIMIT, resetsAt: Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1) };
  if (!token || !c.env.CF_ACCOUNT_ID) return c.json({ ...base, configured: false });
  if (d1UsageCache && Date.now() - d1UsageCache.at < 5 * 60_000) return c.json(d1UsageCache.body);
  const today = new Date().toISOString().slice(0, 10);
  const query = `query($a: String!, $d: Date!) { viewer { accounts(filter: { accountTag: $a }) {
    d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date: $d }) { sum { rowsRead rowsWritten readQueries writeQueries } } } } }`;
  let body: any;
  try {
    const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { a: c.env.CF_ACCOUNT_ID, d: today } }),
    });
    const json: any = await res.json();
    if (!res.ok || json.errors?.length) {
      return c.json({ ...base, configured: true, error: json.errors?.[0]?.message ?? `Cloudflare returned ${res.status}` });
    }
    const groups: any[] = json.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups ?? [];
    const sum = (k: string) => groups.reduce((n, g) => n + Number(g.sum?.[k] ?? 0), 0);
    body = { ...base, configured: true, rowsRead: sum('rowsRead'), rowsWritten: sum('rowsWritten'), readQueries: sum('readQueries'), writeQueries: sum('writeQueries'), fetchedAt: Date.now() };
  } catch (err) {
    return c.json({ ...base, configured: true, error: (err as Error)?.message ?? 'Could not reach Cloudflare' });
  }
  d1UsageCache = { at: Date.now(), body };
  return c.json(body);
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

// ---------- files: list, delete one, purge ----------
// Listing needs view_system (the gate above); deleting also needs delete_messages.

const needDelete = (c: Ctx) => {
  // Base role only: files belong to anyone (staff included), so a custom-role grant (which only reaches plain users) isn't enough.
  if (!(c.get('basePerms') ?? []).includes('delete_messages')) throw new HttpError(403, 'You need the delete messages permission (from your role) to delete files');
};

const filesQuery = z.object({
  kind: z.enum(LIST_KINDS).default('all'),
  sort: z.enum(LIST_SORTS).default('size'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
r.get('/files', async (c) => c.json(await listFiles(c.env, query(c, filesQuery))));

r.delete('/files/:key', async (c) => {
  needDelete(c);
  const key = c.req.param('key');
  if (!isUploadKey(key)) throw new HttpError(400, 'Invalid file key');
  const res = await deleteFiles(c.env, [key], { origin: c.req.url });
  if (!res.removed) throw new HttpError(404, 'File not found');
  const f = res.files[0];
  const refsCleared = f.refs.messages + f.refs.avatars + f.refs.groupPhotos + f.refs.emoji;
  await audit(c.env, c.get('user').id, 'storage.file_delete', 'system', null, { key, size: f.bytes, kind: f.kind, refsCleared, refs: f.refs });
  return c.json({ ok: true, key, bytes: f.bytes, kind: f.kind, refsCleared, refs: f.refs });
});

const purgeSchema = z.object({
  kinds: z.array(z.enum(PURGE_KINDS)).min(1).max(PURGE_KINDS.length).transform((k) => [...new Set(k)]),
  olderThanDays: z.number().int().min(1).max(3650),
  dryRun: z.boolean().optional().default(false),
});
r.post('/purge', async (c) => {
  needDelete(c);
  const b = await body(c, purgeSchema);
  const res = await purgeFiles(c.env, b, { origin: c.req.url });
  if (b.dryRun) return c.json(res);
  const done = res as { removed: number; bytes: number; more: boolean; refs: unknown };
  await audit(c.env, c.get('user').id, 'storage.purge', 'system', null,
    { kinds: b.kinds, olderThanDays: b.olderThanDays, removed: done.removed, bytes: done.bytes, more: done.more, refs: done.refs });
  return c.json({ removed: done.removed, bytes: done.bytes, more: done.more });
});

export default r;
