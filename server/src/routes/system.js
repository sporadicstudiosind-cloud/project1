import { can as canPerm, basePermissions } from '../permissions.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { z } from 'zod';
import { db, DB_FILE } from '../db.js';
import { requireAuth, validate, HttpError } from '../middleware.js';
import { getSetting, audit } from '../settings.js';
import { isSiteAdmin } from '../permissions.js';
import { providerStatus } from '../ai-providers.js';
import { wakeModeration } from '../moderation.js';
import { sweepScheduled } from '../schedule.js';
import { sweepVoiceRetention } from '../voice-retention.js';
import { klipyApiKey } from '../gifs.js';
import { onlineUserCount } from '../socket.js';
import {
  LIST_KINDS, LIST_SORTS, PURGE_KINDS, summarize, fullInventory, listFiles, deleteFiles, purgeFiles, isUploadKey,
} from '../storage-admin.js';
import { purgeStatus } from '../account-purge.js'; // ---- account purge ----

// Admin+ (owner or admin) storage and system view. Mounted at /api/admin/system. Mirrored in worker/src/routes/system.ts
// so both backends return the same JSON (Cloudflare-only fields are null on Node, Node-only fields are null on the Worker).
// Never returns a secret: only booleans, counts and sizes.

const router = Router();
router.use(requireAuth);
router.use((req, _res, next) => {
  // Who can see it is the owner's choice (Roles & permissions → view_system); admins by default.
  if (!canPerm(req.user, 'view_system')) return next(new HttpError(403, 'You do not have permission to see the system view'));
  next();
});

const here = path.dirname(fileURLToPath(import.meta.url));
const num = (v) => Number(v ?? 0);
const DB_LIMIT_BYTES = 500 * 1024 * 1024;
const TABLES = ['users', 'messages', 'reactions', 'conversations', 'conversation_members', 'moderation_flags', 'audit_log', 'files',
  'message_edits', 'push_subscriptions', 'scheduled_messages', 'custom_emoji', 'message_mentions'];

function dbSizeBytes() {
  if (DB_FILE === ':memory:') {
    const p = db.prepare('PRAGMA page_count').get().page_count, s = db.prepare('PRAGMA page_size').get().page_size;
    return num(p) * num(s);
  }
  let n = 0;
  for (const f of [DB_FILE, `${DB_FILE}-wal`]) { try { n += fs.statSync(f).size; } catch { /* no wal */ } }
  return n;
}

const pkgVersion = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'package.json'), 'utf8')).version ?? null; } catch { return null; }
})();
const startedAt = Date.now() - Math.round(process.uptime() * 1000);

function existingTables() {
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  return TABLES.filter((t) => have.has(t));
}

// ---------- routes ----------

router.get('/storage', (_req, res) => {
  const sizeBytes = dbSizeBytes();
  const names = existingTables();
  const counts = names.length ? db.prepare(`SELECT ${names.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`).get() : {};
  const f = summarize(fullInventory());
  res.json({
    driver: 'disk',
    database: { sizeBytes, limitBytes: DB_LIMIT_BYTES, percent: Math.round((sizeBytes / DB_LIMIT_BYTES) * 10000) / 100 },
    tables: names.map((name) => ({ name, rows: num(counts[name]) })),
    files: { measured: true, count: f.count, bytes: f.bytes, byKind: f.byKind },
    retention: { voiceRetentionHours: Number(getSetting('voice_retention_hours')) || 0 },
  });
});

// ---- account purge ---- GET /account-purge (owner only): deleted-account purge jobs, queued files and the one-time
// retroactive sweep's progress. Counts and timestamps only.
router.get('/account-purge', (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'Only the owner can see this');
  res.json(purgeStatus());
});

// The D1 usage card is for the Cloudflare worker; the Node server has no daily read quota.
router.get('/d1-usage', (_req, res) => res.json({ configured: false, nodeServer: true, readLimit: 5_000_000, writeLimit: 100_000 }));

router.get('/status', (req, res) => {
  const io = req.app.get('io');
  const j = db.prepare(`SELECT
    (SELECT COUNT(*) FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL) AS pending,
    (SELECT COUNT(*) FROM scheduled_messages) AS sched, (SELECT MIN(send_at) FROM scheduled_messages) AS next_sched`).get();
  const providers = providerStatus().providers;
  const mem = process.memoryUsage();
  res.json({
    runtime: 'node',
    deploy: {
      versionId: null, versionTag: null, deployedAt: null,
      version: pkgVersion, startedAt, nodeVersion: process.version, uptimeSec: Math.round(process.uptime()),
      memory: { rss: mem.rss, heapUsed: mem.heapUsed },
    },
    realtime: {
      connections: num(io?.engine?.clientsCount), onlineUsers: onlineUserCount(),
      staffSockets: num(io?.sockets?.adapter?.rooms?.get('staff')?.size), pendingReceipts: null, hubStartedAt: null,
    },
    jobs: {
      moderationBacklog: num(j.pending), scheduledPending: num(j.sched), nextScheduledAt: j.next_sched == null ? null : num(j.next_sched),
      voiceRetentionHours: Number(getSetting('voice_retention_hours')) || 0, nextAlarmAt: null,
    },
    services: {
      aiProviders: Object.entries(providers).map(([name, v]) => ({
        name, label: v.label, configured: !!v.configured, available: !!v.available, reason: v.unavailableReason ?? null,
        usedToday: num(v.usedToday), dailyLimit: num(v.dailyLimit),
      })),
      push: !!(process.env.VAPID_PUBLIC_KEY?.trim() && process.env.VAPID_PRIVATE_KEY?.trim()), gifs: klipyApiKey() !== '', workersAiBinding: null, storageDriver: 'disk',
      maintenance: !!getSetting('maintenance_mode'),
    },
    limits: LIMITS,
  });
});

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

// ---------- wake ----------

const WAKE_LIMIT = 6, WAKE_WINDOW_MS = 60_000;
const wakeHits = new Map();
function wakeLimit(userId) {
  const t = Date.now();
  let e = wakeHits.get(userId);
  if (!e || e.reset <= t) { e = { n: 0, reset: t + WAKE_WINDOW_MS }; wakeHits.set(userId, e); }
  if (++e.n > WAKE_LIMIT) throw new HttpError(429, 'Too many wake requests, try again in a minute');
}

const wakeSchema = z.object({ job: z.enum(['moderation', 'scheduled', 'voice']) });
router.post('/wake', validate(wakeSchema), async (req, res) => {
  const { job } = req.body;
  wakeLimit(req.user.id);
  const io = req.app.get('io');
  if (job === 'moderation') wakeModeration();
  else if (job === 'scheduled') await sweepScheduled(io);
  else sweepVoiceRetention(io);
  audit(req.user.id, 'system.wake', 'system', null, { job });
  res.json({ ok: true, job });
});

// ---------- files: list, delete one, purge ----------
// Listing needs view_system (the router gate above); deleting also needs delete_messages.

function requireDelete(req, _res, next) {
  // Base role only: files belong to anyone (staff included), so a custom-role grant (which only reaches plain users) isn't enough.
  if (!basePermissions(req.user).includes('delete_messages')) return next(new HttpError(403, 'You need the delete messages permission (from your role) to delete files'));
  next();
}

const filesQuery = z.object({
  kind: z.enum(LIST_KINDS).default('all'),
  sort: z.enum(LIST_SORTS).default('size'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
router.get('/files', validate(filesQuery, 'query'), (req, res) => {
  res.json(listFiles(req.query));
});

router.delete('/files/:key', requireDelete, (req, res) => {
  const key = req.params.key;
  if (!isUploadKey(key)) throw new HttpError(400, 'Invalid file key');
  const r = deleteFiles(req.app.get('io'), [key]);
  if (!r.removed) throw new HttpError(404, 'File not found');
  const f = r.files[0];
  const refsCleared = f.refs.messages + f.refs.avatars + f.refs.groupPhotos + f.refs.emoji;
  audit(req.user.id, 'storage.file_delete', 'system', null, { key, size: f.bytes, kind: f.kind, refsCleared, refs: f.refs });
  res.json({ ok: true, key, bytes: f.bytes, kind: f.kind, refsCleared, refs: f.refs });
});

const purgeSchema = z.object({
  kinds: z.array(z.enum(PURGE_KINDS)).min(1).max(PURGE_KINDS.length).transform((k) => [...new Set(k)]),
  olderThanDays: z.number().int().min(1).max(3650),
  dryRun: z.boolean().optional().default(false),
});
router.post('/purge', requireDelete, validate(purgeSchema), (req, res) => {
  const r = purgeFiles(req.app.get('io'), req.body);
  if (req.body.dryRun) return res.json(r);
  const { kinds, olderThanDays } = req.body;
  audit(req.user.id, 'storage.purge', 'system', null, { kinds, olderThanDays, removed: r.removed, bytes: r.bytes, more: r.more, refs: r.refs });
  res.json({ removed: r.removed, bytes: r.bytes, more: r.more });
});

export default router;
