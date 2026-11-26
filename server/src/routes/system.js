import { can as canPerm } from '../permissions.js';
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
import { UPLOAD_DIR } from '../app.js';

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
const KINDS = ['photos', 'voice', 'avatars', 'groupPhotos', 'emoji', 'other'];
const EXT_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', webm: 'audio/webm', mp4: 'video/mp4', mov: 'video/quicktime',
  pdf: 'application/pdf', txt: 'text/plain',
};

// ---------- shared shaping (identical in system.ts) ----------

/** {photos, voice, ...} each {count, bytes}, plus the 10 largest. `refs` maps '/uploads/<key>' -> 'avatars'|'groupPhotos'|'emoji'. */
function shapeFiles(entries, refs) {
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { count: 0, bytes: 0 }]));
  const kindOf = (e) => refs.get(`/uploads/${e.key}`)
    ?? (/^image\//.test(e.type) ? 'photos' : /^audio\//.test(e.type) ? 'voice' : 'other');
  let bytes = 0;
  const kinded = entries.map((e) => ({ ...e, kind: kindOf(e) }));
  for (const e of kinded) { byKind[e.kind].count++; byKind[e.kind].bytes += e.size; bytes += e.size; }
  const largest = kinded.sort((a, b) => b.size - a.size || (a.key < b.key ? -1 : 1)).slice(0, 10);
  return { count: entries.length, bytes, byKind, largest };
}
const finishLargest = (largest, who) => largest.map((e) => ({
  id: e.key, name: e.key, url: `/uploads/${e.key}`, type: e.type, bytes: e.size, createdAt: e.createdAt, kind: e.kind, uploaderName: who.get(`/uploads/${e.key}`) ?? null,
}));

// SQL for the three reference lookups (small tables; no message scan except for the 10 largest uploader names).
const REFS_SQL = `SELECT avatar_url AS url, 'avatars' AS kind FROM users WHERE avatar_url LIKE '/uploads/%'
  UNION ALL SELECT avatar_url, 'groupPhotos' FROM conversations WHERE avatar_url LIKE '/uploads/%'
  UNION ALL SELECT url, 'emoji' FROM custom_emoji WHERE url LIKE '/uploads/%'`;
const WHO_SQL = `SELECT url, name FROM (
  SELECT m.attachment_url AS url, u.display_name AS name FROM messages m JOIN users u ON u.id = m.user_id WHERE m.attachment_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT avatar_url, display_name FROM users WHERE avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT c.avatar_url, u.display_name FROM conversations c JOIN users u ON u.id = c.created_by WHERE c.avatar_url IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT e.url, u.display_name FROM custom_emoji e JOIN users u ON u.id = e.created_by WHERE e.url IN (SELECT value FROM json_each(?1)))`;

// ---------- backend-specific ----------

function dbSizeBytes() {
  if (DB_FILE === ':memory:') {
    const p = db.prepare('PRAGMA page_count').get().page_count, s = db.prepare('PRAGMA page_size').get().page_size;
    return num(p) * num(s);
  }
  let n = 0;
  for (const f of [DB_FILE, `${DB_FILE}-wal`]) { try { n += fs.statSync(f).size; } catch { /* no wal */ } }
  return n;
}

function diskFiles() {
  const entries = [];
  try {
    for (const key of fs.readdirSync(UPLOAD_DIR)) {
      try {
        const st = fs.statSync(path.join(UPLOAD_DIR, key));
        if (!st.isFile()) continue;
        const ext = path.extname(key).slice(1).toLowerCase();
        entries.push({ key, type: EXT_TYPES[ext] || 'application/octet-stream', size: st.size, createdAt: Math.round(st.mtimeMs) });
      } catch { /* vanished */ }
    }
  } catch { /* no uploads yet */ }
  return entries;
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
  const entries = diskFiles();
  const refs = new Map(db.prepare(REFS_SQL).all().map((r) => [r.url, r.kind]));
  const f = shapeFiles(entries, refs);
  const top = f.largest;
  const who = top.length
    ? new Map(db.prepare(WHO_SQL).all(JSON.stringify(top.map((e) => `/uploads/${e.key}`))).map((r) => [r.url, r.name]))
    : new Map();
  res.json({
    driver: 'disk',
    database: { sizeBytes, limitBytes: DB_LIMIT_BYTES, percent: Math.round((sizeBytes / DB_LIMIT_BYTES) * 10000) / 100 },
    tables: names.map((name) => ({ name, rows: num(counts[name]) })),
    files: { measured: true, count: f.count, bytes: f.bytes, byKind: f.byKind, largest: finishLargest(top, who) },
    retention: { voiceRetentionHours: Number(getSetting('voice_retention_hours')) || 0 },
  });
});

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

export default router;
