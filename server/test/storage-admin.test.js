// Admin → Storage clean-up: GET /files, DELETE /files/:key, POST /purge (server/src/storage-admin.js + routes/system.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// A private upload directory, so purges here never touch files other test files left in the shared one.
// Set before the app modules load (they read UPLOAD_DIR at import time).
const DIR = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sc-storage-admin-'));
process.env.UPLOAD_DIR = DIR;
const { createApp, makeUser, createDM } = await import('./helpers.js');
const { db } = await import('../src/db.js');
const { setSetting } = await import('../src/settings.js');
const { defaultRolePermissions } = await import('../src/permissions.js');
const { PURGE_BATCH } = await import('../src/storage-admin.js');

const app = createApp();
const DAY = 86_400_000;
const API = '/api/admin/system';
let owner, admin, viewer, alice, bob, dm;

const hexKey = (ext = 'png') => `${crypto.randomBytes(16).toString('hex')}${ext ? `.${ext}` : ''}`;
/** Writes a file into the upload dir with the given age (mtime is the Node backend's upload date). */
function putFile(ext, bytes, ageDays = 0) {
  const key = hexKey(ext);
  const p = path.join(DIR, key);
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  const t = new Date(Date.now() - ageDays * DAY);
  fs.utimesSync(p, t, t);
  return key;
}
const exists = (key) => fs.existsSync(path.join(DIR, key));
async function sendWith(key, body = '', type = 'image/png') {
  const r = await alice.agent.post(`/api/conversations/${dm.id}/messages`).send({ body, attachment: { url: `/uploads/${key}`, name: key, type } });
  expect(r.status).toBe(201);
  return r.body.message.id;
}
const msg = (id) => db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
const clearDir = () => { for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f), { force: true }); };

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'sa_own' });
  admin = await makeUser(app, { prefix: 'sa_adm' });
  viewer = await makeUser(app, { prefix: 'sa_view' });
  alice = await makeUser(app, { prefix: 'sa_a', displayName: 'Alice Uploader' });
  bob = await makeUser(app, { prefix: 'sa_b' });
  await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' });
  await owner.agent.patch(`/api/admin/users/${viewer.user.id}`).send({ role: 'mod' });
  // Mods: view_system only (no delete_messages).
  setSetting('role_permissions', { admin: defaultRolePermissions().admin, mod: ['view_system'] });
  dm = await createDM(alice, bob);
});
afterAll(() => { fs.rmSync(DIR, { recursive: true, force: true }); });

describe('permissions', () => {
  it('view_system can list; view_system alone gets 403 on delete and purge; plain users get 403 everywhere', async () => {
    const key = putFile('png', 10);
    expect((await viewer.agent.get(`${API}/files`)).status).toBe(200);
    const del = await viewer.agent.delete(`${API}/files/${key}`);
    expect(del.status).toBe(403);
    expect(del.body.error).toMatch(/delete messages permission/);
    expect((await viewer.agent.post(`${API}/purge`).send({ kinds: ['photos'], olderThanDays: 1, dryRun: true })).status).toBe(403);
    expect(exists(key)).toBe(true);
    for (const r of [
      await alice.agent.get(`${API}/files`),
      await alice.agent.delete(`${API}/files/${key}`),
      await alice.agent.post(`${API}/purge`).send({ kinds: ['photos'], olderThanDays: 1 }),
    ]) expect(r.status).toBe(403);
    expect(exists(key)).toBe(true);
    // Admins hold delete_messages by default.
    expect((await admin.agent.delete(`${API}/files/${key}`)).status).toBe(200);
    expect(exists(key)).toBe(false);
  });
});

describe('key validation', () => {
  it('refuses anything that is not an upload key, including path traversal', async () => {
    const outside = path.join(path.dirname(DIR), `sa-victim-${process.pid}.txt`);
    fs.writeFileSync(outside, 'keep me');
    const bad = [
      '..%2F' + path.basename(outside), '%2E%2E%2F%2E%2E%2Fetc%2Fpasswd', '..', '.env', 'ABCDEF0123456789ABCDEF0123456789.png',
      'abc.png', `${'a'.repeat(32)}.png.exe`, `${'a'.repeat(32)}.toolongext`, `${'a'.repeat(32)}%00.png`, `${'a'.repeat(31)}g`,
    ];
    for (const k of bad) {
      const r = await owner.agent.delete(`${API}/files/${k}`);
      expect([400, 404]).toContain(r.status);
      if (r.status === 404) expect(r.body.error).not.toBe('File not found');
    }
    expect((await owner.agent.delete(`${API}/files/${'a'.repeat(32)}.png`)).status).toBe(404); // valid but absent
    expect((await owner.agent.delete(`${API}/files/..%2F..%2Fpackage.json`)).status).toBe(400);
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep me');
    fs.rmSync(outside, { force: true });
  });
});

describe('delete one file', () => {
  it('clears the message attachment (keeping text), soft-deletes a now-empty message, and audits', async () => {
    const key = putFile('png', 1234);
    const withText = await sendWith(key, 'look at this');
    const empty = await sendWith(key, '');
    const r = await owner.agent.delete(`${API}/files/${key}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, key, bytes: 1234, kind: 'photos', refsCleared: 2 });
    expect(exists(key)).toBe(false);
    const a = msg(withText), b = msg(empty);
    expect(a).toMatchObject({ body: 'look at this', attachment_url: null, attachment_name: null, attachment_type: null, deleted_at: null });
    expect(b.attachment_url).toBeNull();
    expect(b.deleted_at).not.toBeNull();
    expect(b.body).toBe('');
    const log = db.prepare("SELECT * FROM audit_log WHERE action = 'storage.file_delete' ORDER BY id DESC LIMIT 1").get();
    expect(log.admin_id).toBe(owner.user.id);
    expect(JSON.parse(log.details)).toMatchObject({ key, size: 1234, kind: 'photos', refsCleared: 2 });
    // The conversation shows the text message without the attachment.
    const list = await alice.agent.get(`/api/conversations/${dm.id}/messages`);
    const shown = list.body.messages.find((m) => m.id === withText);
    expect(shown.attachment).toBeNull();
    expect(shown.body).toBe('look at this');
    // A second delete finds nothing.
    expect((await owner.agent.delete(`${API}/files/${key}`)).status).toBe(404);
  });

  it('clears a user avatar, a group photo and a custom emoji', async () => {
    const av = putFile('png', 50), gp = putFile('webp', 60), em = putFile('gif', 70);
    db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(`/uploads/${av}`, bob.user.id);
    const g = await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Pics', memberIds: [bob.user.id] });
    expect(g.status).toBe(201);
    db.prepare('UPDATE conversations SET avatar_url = ? WHERE id = ?').run(`/uploads/${gp}`, g.body.conversation.id);
    db.prepare('INSERT INTO custom_emoji (shortcode, url, created_by, created_at) VALUES (?, ?, ?, ?)').run('sa_party', `/uploads/${em}`, owner.user.id, Date.now());

    const files = (await owner.agent.get(`${API}/files?kind=all&sort=size`)).body.files;
    expect(files.find((f) => f.key === av)).toMatchObject({ kind: 'avatars', refs: { avatars: 1 } });
    expect(files.find((f) => f.key === gp)).toMatchObject({ kind: 'groupPhotos', uploaderName: 'Alice Uploader' });
    expect(files.find((f) => f.key === em)).toMatchObject({ kind: 'emoji' });

    const r1 = await owner.agent.delete(`${API}/files/${av}`);
    expect(r1.body).toMatchObject({ kind: 'avatars', refsCleared: 1, refs: { avatars: 1 } });
    expect(db.prepare('SELECT avatar_url FROM users WHERE id = ?').get(bob.user.id).avatar_url).toBeNull();
    const r2 = await owner.agent.delete(`${API}/files/${gp}`);
    expect(r2.body).toMatchObject({ kind: 'groupPhotos', refsCleared: 1 });
    expect(db.prepare('SELECT avatar_url FROM conversations WHERE id = ?').get(g.body.conversation.id).avatar_url).toBeNull();
    const r3 = await owner.agent.delete(`${API}/files/${em}`);
    expect(r3.body).toMatchObject({ kind: 'emoji', refsCleared: 1 });
    expect(db.prepare("SELECT 1 FROM custom_emoji WHERE shortcode = 'sa_party'").get()).toBeUndefined();
    for (const k of [av, gp, em]) expect(exists(k)).toBe(false);
    const actions = db.prepare("SELECT details FROM audit_log WHERE action = 'storage.file_delete' ORDER BY id DESC LIMIT 3").all().map((x) => JSON.parse(x.details).kind);
    expect(actions.sort()).toEqual(['avatars', 'emoji', 'groupPhotos']);
  });

  it('deletes by key when only references remain (stored object already gone)', async () => {
    const key = hexKey('jpg');
    const id = await sendWith(key, 'ghost', 'image/jpeg');
    const r = await owner.agent.delete(`${API}/files/${key}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ bytes: 0, refsCleared: 1 });
    expect(msg(id).attachment_url).toBeNull();
  });
});

describe('list', () => {
  it('filters by kind and unused, sorts and paginates (50 per page)', async () => {
    clearDir();
    const keys = [];
    for (let i = 0; i < 53; i++) keys.push(putFile('png', 100 + i, i));
    const voice = putFile('webm', 5000, 3);
    const used = keys[10];
    await sendWith(used, 'used one');
    const p1 = (await owner.agent.get(`${API}/files?kind=photos&sort=size&page=1`)).body;
    expect(p1).toMatchObject({ measured: true, total: 53, page: 1, pages: 2, pageSize: 50 });
    expect(p1.files).toHaveLength(50);
    expect(p1.files[0].bytes).toBe(152);
    const p2 = (await owner.agent.get(`${API}/files?kind=photos&sort=size&page=2`)).body;
    expect(p2.files.map((f) => f.bytes)).toEqual([102, 101, 100]);
    const newest = (await owner.agent.get(`${API}/files?kind=all&sort=date`)).body.files;
    expect(newest[0].key).toBe(keys[0]);
    const oldest = (await owner.agent.get(`${API}/files?kind=all&sort=oldest`)).body.files;
    expect(oldest[0].key).toBe(keys[52]);
    const v = (await owner.agent.get(`${API}/files?kind=voice`)).body;
    expect(v.files.map((f) => f.key)).toEqual([voice]);
    const unused = (await owner.agent.get(`${API}/files?kind=unused`)).body;
    expect(unused.total).toBe(53);
    expect(unused.files.some((f) => f.key === used)).toBe(false);
    const u = p1.files.find((f) => f.key === used) ?? p2.files.find((f) => f.key === used);
    expect(u).toMatchObject({ refs: { messages: 1 }, uploaderName: 'Alice Uploader', url: `/uploads/${used}` });
    expect((await owner.agent.get(`${API}/files?kind=nope`)).status).toBe(400);
    expect((await owner.agent.get(`${API}/files?page=0`)).status).toBe(400);
    // Storage summary no longer carries the list.
    expect((await owner.agent.get(`${API}/storage`)).body.files.largest).toBeUndefined();
  });
});

describe('purge', () => {
  it('validates the body', async () => {
    for (const b of [{}, { kinds: [], olderThanDays: 5 }, { kinds: ['avatars'], olderThanDays: 5 }, { kinds: ['photos'], olderThanDays: 0 },
      { kinds: ['photos'], olderThanDays: 3651 }, { kinds: ['photos'], olderThanDays: 1.5 }]) {
      expect((await owner.agent.post(`${API}/purge`).send(b)).status).toBe(400);
    }
  });

  it('age and kind filters: avatars, group photos and emoji are never age-purged; unused needs the unused box', async () => {
    clearDir();
    const oldPhoto = putFile('png', 1000, 40);
    const newPhoto = putFile('png', 1000, 5);
    const oldVoice = putFile('webm', 2000, 40);
    const oldOther = putFile('pdf', 3000, 40);
    const oldAvatar = putFile('png', 400, 400);
    const oldEmoji = putFile('gif', 500, 400);
    db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(`/uploads/${oldAvatar}`, alice.user.id);
    db.prepare('INSERT INTO custom_emoji (shortcode, url, created_by, created_at) VALUES (?, ?, ?, ?)').run('sa_old', `/uploads/${oldEmoji}`, owner.user.id, Date.now());
    const photoMsg = await sendWith(oldPhoto, 'old pic');

    const dry = (kinds, olderThanDays = 30) => owner.agent.post(`${API}/purge`).send({ kinds, olderThanDays, dryRun: true }).then((r) => r.body);
    expect(await dry(['photos'])).toEqual({ count: 1, bytes: 1000 });
    expect(await dry(['photos'], 1)).toEqual({ count: 2, bytes: 2000 });
    expect(await dry(['voice'])).toEqual({ count: 1, bytes: 2000 });
    expect(await dry(['other'])).toEqual({ count: 1, bytes: 3000 });
    // Unused: everything unreferenced and old enough, of any kind (the photo in a message, avatar and emoji are used).
    expect(await dry(['unused'])).toEqual({ count: 2, bytes: 5000 });
    expect(await dry(['photos', 'voice', 'other', 'unused'], 1)).toEqual({ count: 4, bytes: 7000 });
    // A dry run changes nothing and writes no audit entry.
    const audits = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'storage.purge'").get().n;
    expect(audits).toBe(0);
    for (const k of [oldPhoto, newPhoto, oldVoice, oldOther, oldAvatar, oldEmoji]) expect(exists(k)).toBe(true);

    const real = (await owner.agent.post(`${API}/purge`).send({ kinds: ['photos', 'voice', 'other', 'unused'], olderThanDays: 30 })).body;
    expect(real).toEqual({ removed: 3, bytes: 6000, more: false });
    for (const k of [oldPhoto, oldVoice, oldOther]) expect(exists(k)).toBe(false);
    for (const k of [newPhoto, oldAvatar, oldEmoji]) expect(exists(k)).toBe(true);
    expect(msg(photoMsg)).toMatchObject({ body: 'old pic', attachment_url: null, deleted_at: null });
    expect(db.prepare('SELECT avatar_url FROM users WHERE id = ?').get(alice.user.id).avatar_url).toBe(`/uploads/${oldAvatar}`);
    const log = db.prepare("SELECT * FROM audit_log WHERE action = 'storage.purge' ORDER BY id DESC LIMIT 1").get();
    expect(JSON.parse(log.details)).toMatchObject({ kinds: ['photos', 'voice', 'other', 'unused'], olderThanDays: 30, removed: 3, bytes: 6000, more: false });
    db.prepare('UPDATE users SET avatar_url = NULL WHERE id = ?').run(alice.user.id);
  });

  it('batches: the dry run matches the sum of the real runs and `more` is set until the last batch', async () => {
    clearDir();
    const n = PURGE_BATCH * 2 + 3;
    let total = 0;
    for (let i = 0; i < n; i++) { putFile('png', 10 + i, 20 + i); total += 10 + i; }
    const keep = putFile('png', 99, 2);
    const body = { kinds: ['photos'], olderThanDays: 10 };
    const dry = (await owner.agent.post(`${API}/purge`).send({ ...body, dryRun: true })).body;
    expect(dry).toEqual({ count: n, bytes: total });
    const runs = [];
    for (let guard = 0; guard < 10; guard++) {
      const r = (await owner.agent.post(`${API}/purge`).send(body)).body;
      runs.push(r);
      if (!r.more) break;
    }
    expect(runs.map((r) => r.removed)).toEqual([PURGE_BATCH, PURGE_BATCH, 3]);
    expect(runs.map((r) => r.more)).toEqual([true, true, false]);
    expect(runs.reduce((a, r) => a + r.bytes, 0)).toBe(dry.bytes);
    expect(runs.reduce((a, r) => a + r.removed, 0)).toBe(dry.count);
    expect(fs.readdirSync(DIR)).toEqual([keep]);
    // One audit entry per call.
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'storage.purge'").get().n).toBe(1 + runs.length);
    // Nothing left: a further run is a no-op.
    expect((await owner.agent.post(`${API}/purge`).send(body)).body).toEqual({ removed: 0, bytes: 0, more: false });
  });
});
