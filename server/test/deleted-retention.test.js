import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { defaultRolePermissions } from '../src/permissions.js';
import { UPLOAD_DIR } from '../src/app.js';
import { purgeExpiredDeleted, purgeDeletedMessagesForUser, DAY_MS } from '../src/deleted-messages.js';
import { fullInventory } from '../src/storage-admin.js';

// ---- deleted retention ---- view_deleted_messages + the deleted_messages table: deletes keep a copy for staff,
// GET /api/admin/messages/:id/deleted shows it (audited), the purge and account deletion erase it.

let app;
let owner, admin, mod, alice, bob;
let dm;

const post = async (u, conv, payload) => {
  const res = await u.agent.post(`/api/conversations/${conv.id}/messages`).send(typeof payload === 'string' ? { body: payload } : payload);
  expect(res.status).toBe(201);
  return res.body.message;
};
const del = (u, conv, mid) => u.agent.delete(`/api/conversations/${conv.id}/messages/${mid}`);
const view = (u, mid) => u.agent.get(`/api/admin/messages/${mid}/deleted`);
const kept = (mid) => db.prepare('SELECT * FROM deleted_messages WHERE message_id = ?').get(mid);
const auditRows = (mid, adminId) => db.prepare(`SELECT * FROM audit_log WHERE action = 'message.view_deleted' AND target_type = 'message'
  AND target_id = ? AND admin_id = ?`).all(mid, adminId);
async function withRole(prefix, role) {
  const u = await makeUser(app, { prefix });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}
async function upload(u, name, type, content) {
  const res = await u.agent.post('/api/uploads').attach('file', Buffer.from(content), { filename: name, contentType: type });
  expect(res.status).toBe(201);
  return res.body;
}

beforeAll(async () => {
  app = createApp();
  owner = await makeUser(app, { prefix: 'drown' });
  admin = await withRole('dradm', 'admin');
  mod = await withRole('drmod', 'mod');
  alice = await makeUser(app, { prefix: 'drali', displayName: 'Alice Del' });
  bob = await makeUser(app, { prefix: 'drbob', displayName: 'Bob Del' });
  dm = await createDM(alice, bob);
});

describe('permission', () => {
  it('is on by default for admins and mods', () => {
    expect(defaultRolePermissions().admin).toContain('view_deleted_messages');
    expect(defaultRolePermissions().mod).toContain('view_deleted_messages');
  });
});

describe('user delete keeps a copy for staff', () => {
  let msg;
  beforeAll(async () => {
    msg = await post(alice, dm, 'oops, did not mean to send this');
    expect((await del(alice, dm, msg.id)).status).toBe(204);
  });

  it('still wipes the message row and members see nothing', async () => {
    const row = db.prepare('SELECT body, attachment_url, deleted_at FROM messages WHERE id = ?').get(msg.id);
    expect(row.body).toBe('');
    expect(row.attachment_url).toBeNull();
    expect(row.deleted_at).not.toBeNull();
    const list = await bob.agent.get(`/api/conversations/${dm.id}/messages`);
    const m = list.body.messages.find((x) => x.id === msg.id);
    expect(m.deleted).toBe(true);
    expect(m.body).toBe('');
    expect(m.attachment ?? null).toBeNull();
    expect(JSON.stringify(list.body)).not.toContain('did not mean');
    expect(kept(msg.id).body).toBe('oops, did not mean to send this');
  });

  it('a mod can view the deleted content by default, and the view is audited (throttled)', async () => {
    const res = await view(mod, msg.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      messageId: msg.id, conversationId: dm.id, body: 'oops, did not mean to send this', attachment: null,
      deletedByAuthor: true, author: { id: alice.user.id }, deletedBy: { id: alice.user.id },
    });
    expect(res.body.expiresAt - res.body.deletedAt).toBe(30 * DAY_MS);
    expect(auditRows(msg.id, mod.user.id)).toHaveLength(1);
    expect(JSON.parse(auditRows(msg.id, mod.user.id)[0].details)).toMatchObject({ conversationId: dm.id, authorId: alice.user.id });
    expect((await view(mod, msg.id)).status).toBe(200);
    expect(auditRows(msg.id, mod.user.id)).toHaveLength(1);
  });

  it('the owner and admins can view it', async () => {
    expect((await view(owner, msg.id)).status).toBe(200);
    expect((await view(admin, msg.id)).status).toBe(200);
  });

  it('a plain user gets 403, even the author', async () => {
    expect((await view(bob, msg.id)).status).toBe(403);
    expect((await view(alice, msg.id)).status).toBe(403);
    expect(auditRows(msg.id, bob.user.id)).toHaveLength(0);
  });

  it('404 for unknown messages, 409 for messages that are not deleted', async () => {
    expect((await view(mod, 99999999)).status).toBe(404);
    const live = await post(alice, dm, 'still here');
    expect((await view(mod, live.id)).status).toBe(409);
  });

  it('the permission can be removed from a role and given back', async () => {
    const rp = defaultRolePermissions();
    expect((await owner.agent.patch('/api/admin/settings').send({ role_permissions: { mod: rp.mod.filter((k) => k !== 'view_deleted_messages') } })).status).toBe(200);
    const me = await mod.agent.get('/api/auth/me');
    expect(me.body.user?.permissions ?? me.body.permissions).not.toContain('view_deleted_messages');
    expect((await view(mod, msg.id)).status).toBe(403);
    expect((await view(admin, msg.id)).status).toBe(200);
    expect((await owner.agent.patch('/api/admin/settings').send({ role_permissions: { mod: rp.mod } })).status).toBe(200);
    expect((await view(mod, msg.id)).status).toBe(200);
  });
});

describe('staff delete and attachments', () => {
  it('keeps the attachment and the file, records the staff deleter', async () => {
    const up = await upload(alice, 'pic.png', 'image/png', 'not really a png');
    const msg = await post(alice, dm, { body: 'look', attachment: { url: up.url, name: 'pic.png', type: 'image/png' } });
    expect((await admin.agent.delete(`/api/admin/messages/${msg.id}`).send({ reason: 'test cleanup' })).status).toBe(204);
    const res = await view(mod, msg.id);
    expect(res.status).toBe(200);
    expect(res.body.attachment).toMatchObject({ url: up.url, name: 'pic.png', type: 'image/png' });
    expect(res.body.deletedByAuthor).toBe(false);
    expect(res.body.deletedBy).toMatchObject({ id: admin.user.id });
    const key = up.url.replace('/uploads/', '');
    expect(fs.existsSync(path.join(UPLOAD_DIR, key))).toBe(true);
    // Storage admin counts the kept copy as a reference, so an "unused" purge leaves the file alone.
    expect(fullInventory().find((e) => e.key === key)?.used).toBe(true);
  });

  it('a group admin delete is kept too', async () => {
    const grp = (await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Del club', memberIds: [bob.user.id] })).body.conversation;
    const msg = await post(bob, grp, 'bob says hi');
    expect((await del(alice, grp, msg.id)).status).toBe(204);
    const res = await view(mod, msg.id);
    expect(res.body).toMatchObject({ body: 'bob says hi', deletedByAuthor: false, deletedBy: { id: alice.user.id } });
  });
});

describe('retention and purge', () => {
  it('purges rows older than deleted_retention_days and removes their files', async () => {
    const up = await upload(bob, 'old.txt', 'text/plain', 'old file');
    const old = await post(bob, dm, { body: 'old secret', attachment: { url: up.url, name: 'old.txt', type: 'text/plain' } });
    const fresh = await post(bob, dm, 'fresh secret');
    await del(bob, dm, old.id);
    await del(bob, dm, fresh.id);
    db.prepare('UPDATE deleted_messages SET deleted_at = ? WHERE message_id = ?').run(Date.now() - 31 * DAY_MS, old.id);
    const key = up.url.replace('/uploads/', '');
    expect(fs.existsSync(path.join(UPLOAD_DIR, key))).toBe(true);
    const out = purgeExpiredDeleted();
    expect(out.rows).toBeGreaterThanOrEqual(1);
    expect(kept(old.id)).toBeUndefined();
    expect(kept(fresh.id)).toBeTruthy();
    expect(fs.existsSync(path.join(UPLOAD_DIR, key))).toBe(false);
    expect((await view(mod, old.id)).status).toBe(404);
  });

  it('a shorter retention purges sooner; 0 keeps nothing and purges what is kept', async () => {
    const m = await post(bob, dm, 'two days ago');
    await del(bob, dm, m.id);
    db.prepare('UPDATE deleted_messages SET deleted_at = ? WHERE message_id = ?').run(Date.now() - 2 * DAY_MS, m.id);
    expect((await owner.agent.patch('/api/admin/settings').send({ deleted_retention_days: 1 })).status).toBe(200);
    purgeExpiredDeleted();
    expect(kept(m.id)).toBeUndefined();

    expect((await owner.agent.patch('/api/admin/settings').send({ deleted_retention_days: 0 })).status).toBe(200);
    const n = await post(bob, dm, 'not kept at all');
    await del(bob, dm, n.id);
    expect(kept(n.id)).toBeUndefined();
    purgeExpiredDeleted();
    expect(db.prepare('SELECT COUNT(*) AS n FROM deleted_messages').get().n).toBe(0);
    setSetting('deleted_retention_days', 30);
  });

  it('only the owner may change deleted_retention_days, and never above 30', async () => {
    expect((await admin.agent.patch('/api/admin/settings').send({ deleted_retention_days: 10 })).status).toBe(403);
    expect((await owner.agent.patch('/api/admin/settings').send({ deleted_retention_days: 31 })).status).toBe(400);
  });
});

describe('account deletion helper', () => {
  it('purgeDeletedMessagesForUser removes the user\'s kept rows and files, and forgets them as deleter', async () => {
    const carol = await makeUser(app, { prefix: 'drcar' });
    const dm2 = await createDM(carol, bob);
    const up = await upload(carol, 'c.txt', 'text/plain', 'carol file');
    const mine = await post(carol, dm2, { body: 'carol secret', attachment: { url: up.url, name: 'c.txt', type: 'text/plain' } });
    const grp = (await carol.agent.post('/api/conversations').send({ type: 'group', name: 'Carol club', memberIds: [bob.user.id] })).body.conversation;
    const bobs = await post(bob, grp, 'bob in carol club');
    await del(carol, dm2, mine.id);
    await del(carol, grp, bobs.id);
    expect(kept(mine.id)).toBeTruthy();
    expect(kept(bobs.id).deleted_by).toBe(carol.user.id);
    const out = purgeDeletedMessagesForUser(carol.user.id);
    expect(out.rows).toBe(1);
    expect(out.files).toBe(1);
    expect(kept(mine.id)).toBeUndefined();
    expect(fs.existsSync(path.join(UPLOAD_DIR, up.url.replace('/uploads/', '')))).toBe(false);
    expect(kept(bobs.id).deleted_by).toBeNull();
    expect(kept(bobs.id).body).toBe('bob in carol club');
  });
});
