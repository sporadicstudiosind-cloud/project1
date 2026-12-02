import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';
import { setSetting, getSetting } from '../src/settings.js';
import { defaultRolePermissions } from '../src/permissions.js';

// Announcements feed (worker/migrations/0036): posting and deleting need `broadcast`, everyone reads and replies once
// (and edits), replies are visible to staff only, and the login-page notice is readable without auth.

let app;
let owner, admin, mod, alice, bob;
const posted = [];

const ADMIN = '/api/admin/announcements';

async function withRole(prefix, role) {
  const u = await makeUser(app, { prefix });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}
async function post(agent, body = {}) {
  return agent.post(ADMIN).send({ title: 'Schedule change', body: 'Assembly moves to **Room 4**.\nSee https://example.com', ...body });
}
/** Restores the default role permissions (undoes a test's revocation of broadcast). */
function restoreRoles() {
  const d = defaultRolePermissions();
  setSetting('role_permissions', { admin: d.admin, mod: d.mod });
}
function revokeBroadcastFromMods() {
  const d = defaultRolePermissions();
  setSetting('role_permissions', { admin: d.admin, mod: d.mod.filter((k) => k !== 'broadcast') });
}

beforeAll(async () => {
  app = createApp();
  owner = await makeUser(app, { prefix: 'annown' });
  admin = await withRole('annadm', 'admin');
  mod = await withRole('annmod', 'mod');
  alice = await makeUser(app, { prefix: 'annali', displayName: 'Alice Ann' });
  bob = await makeUser(app, { prefix: 'annbob', displayName: 'Bob Ann' });
});

afterAll(() => {
  restoreRoles();
  setSetting('maintenance_mode', false);
  setSetting('public_notice', { text: '', on: false });
});

describe('posting and deleting need broadcast', () => {
  it('a plain user cannot post or delete', async () => {
    const res = await post(alice.agent);
    expect(res.status).toBe(403);
    const del = await alice.agent.delete(`${ADMIN}/1`);
    expect(del.status).toBe(403);
  });

  it('mods have broadcast by default, so a mod can post', async () => {
    const res = await post(mod.agent, { title: 'Mod post', askReply: true, replyPrompt: 'Who are you? Reply with your name and grade' });
    expect(res.status).toBe(201);
    posted.push(res.body.announcement.id);
    expect(res.body.announcement.askReply).toBe(true);
    expect(getSetting('announcement')).toBe('Mod post');
  });

  it('a mod loses posting once broadcast is revoked, and admins keep it', async () => {
    revokeBroadcastFromMods();
    const res = await post(mod.agent, { title: 'Blocked' });
    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('broadcast');
    const ok = await post(admin.agent, { title: 'Admin post' });
    expect(ok.status).toBe(201);
    posted.push(ok.body.announcement.id);
    restoreRoles();
  });

  it('only broadcast can delete; the deleted announcement disappears from the feed', async () => {
    revokeBroadcastFromMods();
    const id = posted[0];
    expect((await mod.agent.delete(`${ADMIN}/${id}`)).status).toBe(403);
    restoreRoles();
    expect((await mod.agent.delete(`${ADMIN}/${id}`)).status).toBe(200);
    const list = await alice.agent.get('/api/announcements');
    expect(list.body.items.map((x) => x.id)).not.toContain(id);
    expect((await alice.agent.post(`/api/announcements/${id}/reply`).send({ body: 'hi' })).status).toBe(404);
  });
});

describe('plain users read and reply once, then edit', () => {
  let askId;
  beforeAll(async () => {
    askId = (await post(admin.agent, { title: 'Who are you?', askReply: true, replyPrompt: 'Reply with your name and grade' })).body.announcement.id;
    posted.push(askId);
  });

  it('reads the feed with author, prompt and no replies of others', async () => {
    const res = await alice.agent.get('/api/announcements');
    expect(res.status).toBe(200);
    const item = res.body.items.find((x) => x.id === askId);
    expect(item).toMatchObject({ title: 'Who are you?', askReply: true, replyPrompt: 'Reply with your name and grade', myReply: null });
    expect(item.author.id).toBe(admin.user.id);
    expect(item).not.toHaveProperty('replyCount');
    expect(res.body.canBroadcast).toBe(false);
  });

  it('sends one reply, refuses a second, and edits the first', async () => {
    const first = await alice.agent.post(`/api/announcements/${askId}/reply`).send({ body: 'Alice, grade 9' });
    expect(first.status).toBe(201);
    const second = await alice.agent.post(`/api/announcements/${askId}/reply`).send({ body: 'again' });
    expect(second.status).toBe(409);
    const edit = await alice.agent.patch(`/api/announcements/${askId}/reply`).send({ body: 'Alice, grade 10' });
    expect(edit.status).toBe(200);
    const mine = (await alice.agent.get('/api/announcements')).body.items.find((x) => x.id === askId);
    expect(mine.myReply.body).toBe('Alice, grade 10');
  });

  it('refuses replies to announcements that do not ask for them, and edits with no reply', async () => {
    const plain = (await post(admin.agent, { title: 'No reply wanted' })).body.announcement.id;
    posted.push(plain);
    expect((await alice.agent.post(`/api/announcements/${plain}/reply`).send({ body: 'x' })).status).toBe(400);
    expect((await bob.agent.patch(`/api/announcements/${askId}/reply`).send({ body: 'x' })).status).toBe(404);
  });

  it('pages with a cursor, newest first, 20 per page', async () => {
    for (let i = 0; i < 21; i += 1) posted.push((await post(admin.agent, { title: `Bulk ${i}` })).body.announcement.id);
    const page1 = await alice.agent.get('/api/announcements');
    expect(page1.body.items).toHaveLength(20);
    expect(page1.body.nextCursor).toBe(page1.body.items.at(-1).id);
    const page2 = await alice.agent.get(`/api/announcements?before=${page1.body.nextCursor}`);
    expect(page2.body.items.every((x) => x.id < page1.body.nextCursor)).toBe(true);
    expect(page2.body.nextCursor).toBeNull();
  });

  it('/api/auth/me carries the latest announcement id for the unread dot', async () => {
    const me = await alice.agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.latestAnnouncementId).toBe(Math.max(...posted.filter(Boolean)));
  });
});

describe('staff see replies, plain users see only their own', () => {
  let id;
  beforeAll(async () => {
    id = (await post(admin.agent, { title: 'Replies test', askReply: true })).body.announcement.id;
    posted.push(id);
    await alice.agent.post(`/api/announcements/${id}/reply`).send({ body: 'ALICE-SECRET-REPLY' });
    await bob.agent.post(`/api/announcements/${id}/reply`).send({ body: 'BOB-SECRET-REPLY' });
  });

  it('plain users cannot list replies and never see others in the feed', async () => {
    expect((await alice.agent.get(`${ADMIN}/${id}/replies`)).status).toBe(403);
    const feed = await bob.agent.get('/api/announcements');
    const text = JSON.stringify(feed.body);
    expect(text).not.toContain('ALICE-SECRET-REPLY');
    expect(text).toContain('BOB-SECRET-REPLY');
  });

  it('staff with broadcast see every reply with names, and a count in the feed', async () => {
    const res = await mod.agent.get(`${ADMIN}/${id}/replies`);
    expect(res.status).toBe(200);
    const names = res.body.replies.map((r) => r.user.name).sort();
    expect(names).toEqual(['Alice Ann', 'Bob Ann']);
    expect(res.body.replies.map((r) => r.body)).toEqual(expect.arrayContaining(['ALICE-SECRET-REPLY', 'BOB-SECRET-REPLY']));
    const feed = await mod.agent.get('/api/announcements');
    expect(feed.body.items.find((x) => x.id === id).replyCount).toBe(2);
    expect(feed.body.canBroadcast).toBe(true);
  });
});

describe('public notice', () => {
  it('is readable without auth and defaults to off', async () => {
    const res = await request(app).get('/api/public/notice');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: '', on: false });
    expect(res.headers['cache-control']).toContain('max-age=30');
  });

  it('is served without auth while maintenance is on, and reflects the owner setting', async () => {
    const set = await owner.agent.put(`${ADMIN}/public-notice`).send({ text: 'Server maintenance tonight', on: true });
    expect(set.status).toBe(200);
    setSetting('maintenance_mode', true);
    const res = await request(app).get('/api/public/notice');
    setSetting('maintenance_mode', false);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: 'Server maintenance tonight', on: true });
  });

  it('cannot be changed by a plain user', async () => {
    const res = await alice.agent.put(`${ADMIN}/public-notice`).send({ text: 'x', on: true });
    expect(res.status).toBe(403);
  });
});
