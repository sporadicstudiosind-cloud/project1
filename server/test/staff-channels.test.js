import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db, ensureGlobalConversation, globalConversationId } from '../src/db.js';

// #court (owner + admins) and #mods (owner, admins, mods): membership always equals rank, and nobody else can read them.
const app = createApp();
const kinds = async (u) => (await u.agent.get('/api/conversations')).body.conversations.map((c) => c.globalKind).filter((k) => k === 'court' || k === 'mods').sort();
const post = (u, id, body) => u.agent.post(`/api/conversations/${id}/messages`).send({ body });
let owner; let admin; let mod; let plain; let court; let mods;

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'sco' }); // the first account is the owner
  admin = await makeUser(app, { prefix: 'sca' });
  mod = await makeUser(app, { prefix: 'scm' });
  plain = await makeUser(app, { prefix: 'scp' });
  court = globalConversationId('court'); mods = globalConversationId('mods');
  expect((await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' })).status).toBe(200);
  expect((await owner.agent.patch(`/api/admin/users/${mod.user.id}`).send({ role: 'mod' })).status).toBe(200);
});

describe('staff channels', () => {
  it('everyone sees exactly the channels of their rank, with a member list', async () => {
    expect(await kinds(owner)).toEqual(['court', 'mods']);
    expect(await kinds(admin)).toEqual(['court', 'mods']);
    expect(await kinds(mod)).toEqual(['mods']);
    expect(await kinds(plain)).toEqual([]);
    const c = (await owner.agent.get(`/api/conversations/${court}`)).body.conversation;
    expect(c).toMatchObject({ name: 'court', isGlobal: true, globalKind: 'court', notify: 'all', slowModeSeconds: 0 });
    expect(c.members.map((m) => m.id).sort()).toEqual([owner.user.id, admin.user.id].sort());
  });

  it('members can talk; others can neither read nor write', async () => {
    expect((await post(admin, court, 'case one')).status).toBe(201);
    expect((await post(mod, mods, 'on it')).status).toBe(201);
    for (const [u, id] of [[mod, court], [plain, court], [plain, mods]]) {
      expect((await post(u, id, 'let me in')).status).toBe(403);
      expect((await u.agent.get(`/api/conversations/${id}/messages`)).status).toBe(403);
      expect((await u.agent.get(`/api/conversations/${id}`)).status).toBe(403);
    }
    const found = await plain.agent.get('/api/conversations/search/messages').query({ q: 'case' });
    expect(JSON.stringify(found.body)).not.toContain('case one');
  });

  it('a mod cannot open #court through the admin tools, an admin can', async () => {
    const tools = [`/api/admin/conversations/${court}/messages`, ...['overview', 'find', 'members', 'media', 'moderation'].map((t) => `/api/admin/conversations/${court}/${t}`)];
    for (const url of tools) {
      expect([403, 404], url).toContain((await mod.agent.get(url)).status);
      expect((await admin.agent.get(url)).status, url).toBe(200);
    }
    const seen = (await mod.agent.get('/api/admin/conversations/browse')).body.conversations?.map((c) => c.kind) ?? [];
    expect(seen).not.toContain('court');
    expect((await admin.agent.get('/api/admin/conversations/browse')).body.conversations.map((c) => c.kind)).toContain('court');
  });

  it('nobody can add, remove or leave by hand, and #court never reaches the review queue', async () => {
    expect((await owner.agent.post(`/api/conversations/${court}/members`).send({ userIds: [plain.user.id] })).status).toBe(403);
    expect((await admin.agent.delete(`/api/conversations/${court}/members/${admin.user.id}`)).status).toBe(403);
    const m = (await post(admin, court, 'report me')).body.message;
    expect((await owner.agent.post(`/api/conversations/${court}/messages/${m.id}/report`).send({ reason: 'x' })).status).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS n FROM moderation_flags WHERE conversation_id = ?').get(court).n).toBe(0);
  });

  it('a change of rank opens and closes the channels at once', async () => {
    expect((await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'mod' })).status).toBe(200);
    expect(await kinds(admin)).toEqual(['mods']);
    expect((await admin.agent.get(`/api/conversations/${court}/messages`)).status).toBe(403);
    expect((await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'user' })).status).toBe(200);
    expect(await kinds(admin)).toEqual([]);
    expect((await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' })).status).toBe(200);
    expect(await kinds(admin)).toEqual(['court', 'mods']);
    ensureGlobalConversation(); // booting again adds nobody
    expect(await kinds(plain)).toEqual([]);
    expect(await kinds(mod)).toEqual(['mods']);
  });
});
