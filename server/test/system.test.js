import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';
import { UPLOAD_DIR } from '../src/app.js';
import { setSetting } from '../src/settings.js';

const app = createApp();
let owner, admin, mod, user;
const SECRETS = ['sk-or-SECRETKEY-aaaa1111', 'gem-SECRETKEY-bbbb2222', 'klipy-SECRETKEY-cccc3333', 'vapid-private-SECRET-dddd4444'];

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'syown' });
  admin = await makeUser(app, { prefix: 'syadm' });
  mod = await makeUser(app, { prefix: 'symod' });
  user = await makeUser(app, { prefix: 'syusr' });
  await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' });
  await owner.agent.patch(`/api/admin/users/${mod.user.id}`).send({ role: 'mod' });
  setSetting('openrouter_api_key', SECRETS[0]);
  setSetting('gemini_api_key', SECRETS[1]);
  setSetting('klipy_api_key', SECRETS[2]);
  process.env.VAPID_PRIVATE_KEY = SECRETS[3];
  process.env.VAPID_PUBLIC_KEY = 'BPublicKeyNotSecret';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'jwt-secret-for-system-test';
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, 'a'.repeat(32) + '.png'), Buffer.alloc(3000));
  fs.writeFileSync(path.join(UPLOAD_DIR, 'b'.repeat(32) + '.webm'), Buffer.alloc(500));
  fs.writeFileSync(path.join(UPLOAD_DIR, 'c'.repeat(32) + '.png'), Buffer.alloc(100));
  db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(`/uploads/${'c'.repeat(32)}.png`, user.user.id);
});

const URLS = ['/api/admin/system/storage', '/api/admin/system/status'];

describe('system access', () => {
  it('allows owner and admin, refuses mod and user with Admins only', async () => {
    for (const url of URLS) {
      expect((await owner.agent.get(url)).status).toBe(200);
      expect((await admin.agent.get(url)).status).toBe(200);
      for (const who of [mod, user]) {
        const r = await who.agent.get(url);
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('You do not have permission to see the system view');
      }
    }
    for (const who of [mod, user]) {
      const r = await who.agent.post('/api/admin/system/wake').send({ job: 'moderation' });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('You do not have permission to see the system view');
    }
  });
  it('requires sign-in', async () => {
    const request = (await import('supertest')).default;
    expect((await request(app).get(URLS[0])).status).toBe(401);
  });
  it('never returns a secret', async () => {
    for (const url of URLS) {
      const text = JSON.stringify((await owner.agent.get(url)).body);
      for (const s of SECRETS) expect(text).not.toContain(s);
      expect(text).not.toContain(process.env.JWT_SECRET);
    }
  });
});

describe('storage', () => {
  it('reports database size, sane table counts and files by kind', async () => {
    const r = (await owner.agent.get(URLS[0])).body;
    expect(r.driver).toBe('disk');
    expect(r.database.limitBytes).toBe(500 * 1024 * 1024);
    expect(r.database.sizeBytes).toBeGreaterThan(0);
    expect(r.database.percent).toBeGreaterThanOrEqual(0);
    const rows = Object.fromEntries(r.tables.map((t) => [t.name, t.rows]));
    expect(rows.users).toBe(db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
    expect(rows.users).toBeGreaterThanOrEqual(4);
    expect(rows.audit_log).toBeGreaterThanOrEqual(2);
    for (const t of r.tables) expect(Number.isInteger(t.rows) && t.rows >= 0).toBe(true);
    expect(r.files.count).toBeGreaterThanOrEqual(3);
    expect(r.files.byKind.photos.count).toBeGreaterThanOrEqual(1);
    expect(r.files.byKind.voice).toMatchObject({ count: 1, bytes: 500 });
    expect(r.files.byKind.avatars).toMatchObject({ count: 1, bytes: 100 });
    const sum = Object.values(r.files.byKind).reduce((a, k) => a + k.bytes, 0);
    expect(sum).toBe(r.files.bytes);
    expect(r.files.largest).toBeUndefined(); // the file list moved to GET /files
    const list = (await owner.agent.get('/api/admin/system/files?sort=size')).body;
    expect(list.files[0]).toMatchObject({ bytes: 3000, kind: 'photos', type: 'image/png' });
    expect(list.files.find((f) => f.kind === 'avatars').uploaderName).toBe(user.user.displayName);
    expect(r.retention).toEqual({ voiceRetentionHours: expect.any(Number) });
  });
});

describe('status', () => {
  it('reports deploy, realtime, jobs, services and limits', async () => {
    const r = (await owner.agent.get(URLS[1])).body;
    expect(r.deploy).toMatchObject({ versionId: null, nodeVersion: process.version });
    expect(r.deploy.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(r.deploy.memory.rss).toBeGreaterThan(0);
    expect(r.realtime.connections).toBeGreaterThanOrEqual(0);
    expect(r.jobs).toMatchObject({ moderationBacklog: expect.any(Number), scheduledPending: expect.any(Number), nextAlarmAt: null });
    const or = r.services.aiProviders.find((p) => p.name === 'openrouter');
    expect(or).toMatchObject({ configured: true, dailyLimit: expect.any(Number) });
    expect(r.services).toMatchObject({ push: true, gifs: true, workersAiBinding: null, storageDriver: 'disk', maintenance: false });
    expect(r.limits.dashboardUrl).toBe('https://dash.cloudflare.com/');
    expect(r.limits.items.map((i) => i.name)).toContain('Workers AI');
  });
});

describe('wake', () => {
  it('validates the job, audits system.wake and is limited to 6 per minute per admin', async () => {
    expect((await admin.agent.post('/api/admin/system/wake').send({ job: 'nope' })).status).toBe(400);
    const before = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'system.wake'").get().n;
    for (const job of ['moderation', 'scheduled', 'voice']) {
      const r = await admin.agent.post('/api/admin/system/wake').send({ job });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true, job });
    }
    const rows = db.prepare("SELECT admin_id, details FROM audit_log WHERE action = 'system.wake' ORDER BY id DESC LIMIT 3").all();
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'system.wake'").get().n).toBe(before + 3);
    expect(rows.every((x) => x.admin_id === admin.user.id)).toBe(true);
    expect(rows.map((x) => JSON.parse(x.details).job).sort()).toEqual(['moderation', 'scheduled', 'voice']);
    for (let i = 0; i < 3; i++) expect((await admin.agent.post('/api/admin/system/wake').send({ job: 'voice' })).status).toBe(200);
    const limited = await admin.agent.post('/api/admin/system/wake').send({ job: 'voice' });
    expect(limited.status).toBe(429);
    // the limit is per admin
    expect((await owner.agent.post('/api/admin/system/wake').send({ job: 'voice' })).status).toBe(200);
  });
});

describe('owner configures who can see System and Analytics', () => {
  it('a mod granted view_system can open it; revoking takes it away again', async () => {
    const { createApp, makeUser } = await import('./helpers.js');
    const app2 = createApp();
    // This file's own app already has an owner; reuse its owner via a fresh login is overkill:
    // grant through the role_permissions setting directly.
    const { setSetting, getSetting } = await import('../src/settings.js');
    const before = getSetting('role_permissions');
    const mod = await makeUser(app2, { prefix: 'sysmod' });
    const { db } = await import('../src/db.js');
    db.prepare("UPDATE users SET role = 'mod' WHERE id = ?").run(mod.user.id);
    expect((await mod.agent.get('/api/admin/system/status')).status).toBe(403);
    setSetting('role_permissions', { ...before, mod: [...(before?.mod ?? []), 'view_system'] });
    expect((await mod.agent.get('/api/admin/system/status')).status).toBe(200);
    expect((await mod.agent.get('/api/admin/analytics/overview')).status).toBe(403); // analytics still owner-only
    setSetting('role_permissions', { ...before, mod: [...(before?.mod ?? []), 'view_analytics'] });
    expect((await mod.agent.get('/api/admin/analytics/overview')).status).toBe(200);
    setSetting('role_permissions', before);
    expect((await mod.agent.get('/api/admin/system/status')).status).toBe(403);
  });
});
