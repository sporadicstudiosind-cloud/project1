import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';
import { UPLOAD_DIR } from '../src/app.js';
import { permissionForSetting } from '../src/permissions.js';
import { sweepVoiceRetention } from '../src/voice-retention.js';

const app = createApp();
let owner, modU, userA, userB, conv;
const HOUR = 3600e3;

async function withRole(role) {
  const u = await makeUser(app, { prefix: role });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}
async function sendClip(type, name, ageHours) {
  const up = await userA.agent.post('/api/uploads').attach('file', Buffer.from('fake-audio'), { filename: name, contentType: type });
  expect(up.status).toBe(201);
  const res = await userA.agent.post(`/api/conversations/${conv.id}/messages`)
    .send({ body: '', attachment: { url: up.body.url, name, type } });
  expect(res.status).toBe(201);
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(Date.now() - ageHours * HOUR, res.body.message.id);
  return { id: res.body.message.id, file: path.join(UPLOAD_DIR, path.basename(up.body.url)) };
}

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'vown' });
  modU = await withRole('mod');
  userA = await makeUser(app, { prefix: 'va' });
  userB = await makeUser(app, { prefix: 'vb' });
  conv = await createDM(userA, userB);
});

describe('voice_retention_hours permissions and meta', () => {
  it('maps to delete_messages', () => {
    expect(permissionForSetting('voice_retention_hours')).toBe('delete_messages');
  });
  it('mods may change it, plain users may not, validation applies', async () => {
    expect((await modU.agent.patch('/api/admin/settings').send({ voice_retention_hours: 72 })).status).toBe(200);
    expect((await userA.agent.patch('/api/admin/settings').send({ voice_retention_hours: 1 })).status).toBe(403);
    expect((await owner.agent.patch('/api/admin/settings').send({ voice_retention_hours: 9000 })).status).toBe(400);
    expect((await owner.agent.patch('/api/admin/settings').send({ voice_retention_hours: -1 })).status).toBe(400);
    const meta = await userA.agent.get('/api/meta');
    expect(meta.body.voiceRetentionHours).toBe(72);
  });
});

describe('voice sweeper', () => {
  it('does nothing when retention is 0', async () => {
    await owner.agent.patch('/api/admin/settings').send({ voice_retention_hours: 0 });
    const old = await sendClip('audio/webm', 'v0.webm', 1000);
    expect(sweepVoiceRetention(null)).toBe(0);
    expect(fs.existsSync(old.file)).toBe(true);
  });

  it('deletes only expired audio, removes the file and soft-deletes the message', async () => {
    const oldAudio = await sendClip('audio/webm', 'old.webm', 50);
    const newAudio = await sendClip('audio/webm', 'new.webm', 1);
    const oldText = await sendClip('text/plain', 'old.txt', 500);
    expect((await owner.agent.patch('/api/admin/settings').send({ voice_retention_hours: 24 })).status).toBe(200);
    // the PATCH already swept; a second pass finds nothing more
    expect(sweepVoiceRetention(null)).toBe(0);
    const row = (id) => db.prepare('SELECT body, deleted_at, attachment_url, attachment_name, attachment_type FROM messages WHERE id = ?').get(id);
    expect(row(oldAudio.id)).toMatchObject({ body: '', attachment_url: null, attachment_name: null, attachment_type: null });
    expect(row(oldAudio.id).deleted_at).not.toBeNull();
    expect(fs.existsSync(oldAudio.file)).toBe(false);
    expect(row(newAudio.id).deleted_at).toBeNull();
    expect(fs.existsSync(newAudio.file)).toBe(true);
    expect(row(oldText.id).deleted_at).toBeNull();
    expect(fs.existsSync(oldText.file)).toBe(true);
    // time passes: the recent clip expires too
    expect(sweepVoiceRetention(null, Date.now() + 2 * 24 * HOUR)).toBe(1);
    expect(fs.existsSync(newAudio.file)).toBe(false);
  });
});
