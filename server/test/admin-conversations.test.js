import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db, globalConversationId } from '../src/db.js';
import { setSetting, getSetting } from '../src/settings.js';
import { defaultRolePermissions } from '../src/permissions.js';

// Admin → Conversations: list filters and sort, the detail endpoints (each view audited), member removal with the
// hierarchy, the delete guard for global channels, and permission gating. The first account of this file is the owner.

const app = createApp();
let owner, admin, mod, alice, bob, carol, dave;
let dm, grp, quiet, general, suggestions;
let aliceMsg, hiddenMsg, deletedMsg;
const BASE = '/api/admin/conversations';

const post = (u, conv, body) => u.agent.post(`/api/conversations/${conv.id}/messages`).send({ body });
const views = (convId, adminId) => db.prepare(`SELECT details FROM audit_log WHERE action = 'view_conversation' AND target_type = 'conversation'
  AND target_id = ? AND admin_id = ? ORDER BY id`).all(convId, adminId).map((r) => JSON.parse(r.details));
const insertFlag = (o) => Number(db.prepare(`INSERT INTO moderation_flags
  (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, status, created_at)
  VALUES (?,?,?,?,?,?,?,?,?,?)`).run(o.messageId ?? null, o.userId, o.conversationId, o.body ?? 'bad words', '["harassment"]', 'medium', 'r',
  'ai', o.status ?? 'open', Date.now()).lastInsertRowid);
const browse = (u, q = {}) => u.agent.get(`${BASE}/browse`).query(q);
const ids = (res) => res.body.conversations.map((c) => c.id);

async function withRole(prefix, role, displayName) {
  const u = await makeUser(app, { prefix, displayName });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'acown' });
  admin = await withRole('acadm', 'admin');
  mod = await withRole('acmod', 'mod');
  alice = await makeUser(app, { prefix: 'acali', displayName: 'Alice Conv' });
  bob = await makeUser(app, { prefix: 'acbob', displayName: 'Bob Conv' });
  carol = await makeUser(app, { prefix: 'accar', displayName: 'Carol Conv' });
  dave = await makeUser(app, { prefix: 'acdav', displayName: 'Dave Conv' });
  // Mods get conversation viewing and member management for these tests (not their defaults).
  setSetting('role_permissions', { admin: defaultRolePermissions().admin, mod: [...defaultRolePermissions().mod, 'view_conversations', 'edit_users'] });

  dm = await createDM(alice, bob);
  grp = (await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Book club', memberIds: [bob.user.id, carol.user.id, admin.user.id] })).body.conversation;
  quiet = (await carol.agent.post('/api/conversations').send({ type: 'group', name: 'Quiet room', memberIds: [dave.user.id] })).body.conversation;
  general = globalConversationId('general');
  suggestions = globalConversationId('suggestions');

  aliceMsg = (await post(alice, dm, 'hello bob, pineapple pizza tonight?')).body.message;
  await post(bob, dm, 'sure thing');
  for (let i = 0; i < 4; i++) await post(alice, grp, `chapter ${i} thoughts`);
  hiddenMsg = (await post(bob, grp, 'spoilers everywhere')).body.message;
  deletedMsg = (await post(carol, grp, 'oops wrong chat')).body.message;
  expect((await owner.agent.post(`/api/admin/messages/${hiddenMsg.id}/hide`).send({ hidden: true })).status).toBe(200);
  expect((await owner.agent.delete(`/api/admin/messages/${deletedMsg.id}`)).status).toBe(204);
  insertFlag({ messageId: hiddenMsg.id, userId: bob.user.id, conversationId: grp.id });
  insertFlag({ messageId: aliceMsg.id, userId: alice.user.id, conversationId: dm.id, status: 'dismissed' });
  // Quiet room: no messages, created long ago.
  db.prepare('UPDATE conversations SET created_at = ? WHERE id = ?').run(Date.now() - 90 * 86400000, quiet.id);
});

describe('list: filters and sort', () => {
  it('returns the new columns and keeps the old list endpoint working', async () => {
    const res = await browse(owner, { type: 'group' });
    expect(res.status).toBe(200);
    const book = res.body.conversations.find((c) => c.id === grp.id);
    expect(book).toMatchObject({
      kind: 'group', name: 'Book club', memberCount: 4, messageCount: 6, openFlags: 1, flags: 1,
      createdBy: { id: alice.user.id, username: alice.user.username },
    });
    expect(book.lastMessageAt).toBeGreaterThan(0);
    expect(book.members.map((m) => m.id)).toContain(bob.user.id);
    expect(res.body.pageSize).toBe(25);
    expect((await owner.agent.get('/api/admin/conversations')).status).toBe(200);
  });

  it('filters by type', async () => {
    expect(ids(await browse(owner, { type: 'dm' }))).toEqual([dm.id]);
    const g = ids(await browse(owner, { type: 'global' }));
    expect(g.sort()).toEqual(expect.arrayContaining([general, suggestions])); expect(g).toHaveLength(4);
    const groups = ids(await browse(owner, { type: 'group' }));
    expect(groups).toEqual(expect.arrayContaining([grp.id, quiet.id]));
    expect(groups).not.toContain(general);
    const dmRow = (await browse(owner, { type: 'dm' })).body.conversations[0];
    expect(dmRow.members.map((m) => m.displayName).sort()).toEqual(['Alice Conv', 'Bob Conv']);
  });

  it('filters by open flags and by hidden/deleted messages', async () => {
    expect(ids(await browse(owner, { flags: 'open' }))).toEqual([grp.id]);
    expect(ids(await browse(owner, { moderated: 'hidden' }))).toEqual([grp.id]);
    expect(ids(await browse(owner, { moderated: 'deleted' }))).toEqual([grp.id]);
    expect(ids(await browse(owner, { moderated: 'either' }))).toEqual([grp.id]);
  });

  it('filters by activity window', async () => {
    const active = ids(await browse(owner, { active: '24h' }));
    expect(active).toEqual(expect.arrayContaining([dm.id, grp.id]));
    expect(active).not.toContain(quiet.id);
    expect(ids(await browse(owner, { active: 'inactive', type: 'group' }))).toContain(quiet.id);
    expect(ids(await browse(owner, { active: 'inactive', type: 'group' }))).not.toContain(grp.id);
  });

  it('filters by creator and by member (username, @username or #id)', async () => {
    const byCarol = await browse(owner, { createdBy: carol.user.username });
    expect(ids(byCarol)).toEqual([quiet.id]);
    expect(byCarol.body.filters.createdBy).toMatchObject({ id: carol.user.id });
    const daveIn = ids(await browse(owner, { member: `@${dave.user.username}` }));
    expect(daveIn).toEqual(expect.arrayContaining([quiet.id, general, suggestions]));
    expect(daveIn).not.toContain(grp.id);
    expect(ids(await browse(owner, { member: `#${bob.user.id}`, type: 'dm' }))).toEqual([dm.id]);
    const unknown = await browse(owner, { member: 'nobody_by_this_name' });
    expect(unknown.body).toMatchObject({ total: 0, unresolved: ['member'] });
  });

  it('sorts by messages, members, flags and created (both directions)', async () => {
    const byMessages = ids(await browse(owner, { type: 'group', sort: 'messages' }));
    expect(byMessages.indexOf(grp.id)).toBeLessThan(byMessages.indexOf(quiet.id));
    const asc = ids(await browse(owner, { type: 'group', sort: 'messages', dir: 'asc' }));
    expect(asc.indexOf(quiet.id)).toBeLessThan(asc.indexOf(grp.id));
    const byMembers = (await browse(owner, { sort: 'members' })).body.conversations;
    expect(byMembers[0].isGlobal).toBe(true);
    expect(ids(await browse(owner, { sort: 'flags' }))[0]).toBe(grp.id);
    expect(ids(await browse(owner, { sort: 'created', dir: 'asc', type: 'group' }))[0]).toBe(quiet.id);
    expect((await browse(owner, { sort: 'nope' })).status).toBe(400);
  });

  it('keeps the message counter in step with inserts and deletes', async () => {
    const row = () => db.prepare('SELECT message_count FROM conversations WHERE id = ?').get(dm.id).message_count;
    const before = row();
    const m = (await post(bob, dm, 'counter check')).body.message;
    expect(row()).toBe(before + 1);
    db.prepare('DELETE FROM messages WHERE id = ?').run(m.id);
    expect(row()).toBe(before);
  });
});

describe('detail endpoints', () => {
  it('overview returns tiles, sparkline, top posters, settings and actions, and is audited', async () => {
    db.prepare(`DELETE FROM audit_log WHERE action = 'view_conversation'`).run();
    const res = await owner.agent.get(`${BASE}/${grp.id}/overview`);
    expect(res.status).toBe(200);
    expect(res.body.conversation).toMatchObject({ id: grp.id, kind: 'group', name: 'Book club', memberCount: 4, slowModeSeconds: 0, createdBy: { id: alice.user.id } });
    expect(res.body.stats).toMatchObject({ messages: 6, last7: 6, last30: 6, members: 4, files: 0, flagsOpen: 1, flagsTotal: 1, hidden: 1, deleted: 1 });
    expect(res.body.daily30).toHaveLength(30);
    expect(res.body.daily30.at(-1).count).toBe(6);
    expect(res.body.topPosters[0]).toMatchObject({ id: alice.user.id, count: 4 });
    expect(res.body.actions).toMatchObject({ rename: null, slowMode: null, delete: null, removeMembers: null });
    expect(res.body.deletePhrase).toBe('Book club');
    expect(views(grp.id, owner.user.id)).toEqual([{ tab: 'overview' }]);
    // Throttled: the same view within the hour is not logged twice.
    await owner.agent.get(`${BASE}/${grp.id}/overview`);
    expect(views(grp.id, owner.user.id)).toHaveLength(1);
  });

  it('every tab is audited separately', async () => {
    for (const tab of ['members', 'media', 'moderation']) expect((await owner.agent.get(`${BASE}/${grp.id}/${tab}`)).status).toBe(200);
    expect((await owner.agent.get(`${BASE}/${grp.id}/find`).query({ filter: 'hidden' })).status).toBe(200);
    expect(views(grp.id, owner.user.id).map((d) => d.tab)).toEqual(['overview', 'members', 'media', 'moderation', 'transcript']);
  });

  it('requires and records a reason when safety_transcript_reason is on', async () => {
    const before = getSetting('safety_transcript_reason');
    setSetting('safety_transcript_reason', true);
    try {
      expect((await admin.agent.get(`${BASE}/${dm.id}/overview`)).status).toBe(400);
      expect((await admin.agent.get(`${BASE}/${dm.id}/overview`).query({ reason: 'ok' })).status).toBe(400);
      expect((await admin.agent.get(`${BASE}/${dm.id}/overview`).query({ reason: 'report #12' })).status).toBe(200);
      expect(views(dm.id, admin.user.id)).toEqual([{ tab: 'overview', reason: 'report #12' }]);
    } finally {
      setSetting('safety_transcript_reason', before ?? false);
    }
  });

  it('find: filter chips, search and date jump', async () => {
    const hidden = (await owner.agent.get(`${BASE}/${grp.id}/find`).query({ filter: 'hidden' })).body;
    expect(hidden.messages.map((m) => m.id)).toEqual([hiddenMsg.id]);
    expect(hidden.total).toBe(1);
    const deleted = (await owner.agent.get(`${BASE}/${grp.id}/find`).query({ filter: 'deleted' })).body;
    expect(deleted.messages.map((m) => m.id)).toEqual([deletedMsg.id]);
    const flagged = (await owner.agent.get(`${BASE}/${grp.id}/find`).query({ filter: 'flagged' })).body;
    expect(flagged.messages.map((m) => m.id)).toEqual([hiddenMsg.id]);
    const search = (await owner.agent.get(`${BASE}/${dm.id}/find`).query({ q: 'pinea' })).body;
    expect(search.messages.map((m) => m.id)).toEqual([aliceMsg.id]);
    // Search stays inside the conversation.
    expect((await owner.agent.get(`${BASE}/${grp.id}/find`).query({ q: 'pineapple' })).body.messages).toHaveLength(0);
    const paged = (await owner.agent.get(`${BASE}/${grp.id}/find`).query({ limit: 2 })).body;
    expect(paged.messages).toHaveLength(2);
    expect(paged.hasMore).toBe(true);
    expect(paged.messages[0].id).toBeLessThan(paged.messages[1].id);
    const at = (await owner.agent.get(`${BASE}/${grp.id}/at`).query({ t: 0 })).body;
    expect(at.exact).toBe(true);
    expect(typeof at.messageId).toBe('number');
    const future = (await owner.agent.get(`${BASE}/${grp.id}/at`).query({ t: Date.now() + 86400000 })).body;
    expect(future).toMatchObject({ messageId: deletedMsg.id, exact: false });
  });

  it('members list carries group roles, counts and per-member removability', async () => {
    const res = await mod.agent.get(`${BASE}/${grp.id}/members`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    const by = Object.fromEntries(res.body.members.map((m) => [m.id, m]));
    expect(by[alice.user.id]).toMatchObject({ groupRole: 'owner', messageCount: 4, removable: null, notify: 'all' });
    expect(by[admin.user.id]).toMatchObject({ siteRole: 'admin', removable: 'You cannot act on this user' });
    expect(res.body.members[0].id).toBe(alice.user.id); // owners first
  });

  it('moderation lists all flags and the audit trail', async () => {
    const res = (await owner.agent.get(`${BASE}/${grp.id}/moderation`)).body;
    expect(res.counts).toMatchObject({ open: 1, total: 1 });
    expect(res.flags[0]).toMatchObject({ messageId: hiddenMsg.id, status: 'open', messageHidden: true });
    const actions = res.audit.map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['message.hide', 'message.delete', 'view_conversation']));
    // Without view_audit the audit section is withheld.
    const before = getSetting('role_permissions');
    setSetting('role_permissions', { ...before, mod: before.mod.filter((k) => k !== 'view_audit') });
    try {
      expect((await mod.agent.get(`${BASE}/${grp.id}/moderation`)).body.audit).toBeNull();
    } finally {
      setSetting('role_permissions', before);
    }
  });

  it('media lists attachments with a delete flag', async () => {
    db.prepare(`INSERT INTO messages (conversation_id, user_id, body, attachment_url, attachment_name, attachment_type, created_at)
      VALUES (?, ?, '', ?, 'cat.png', 'image/png', ?)`).run(quiet.id, carol.user.id, `/uploads/${'a'.repeat(32)}.png`, Date.now());
    const res = (await owner.agent.get(`${BASE}/${quiet.id}/media`)).body;
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({ kind: 'image', key: `${'a'.repeat(32)}.png`, name: 'cat.png' });
    expect(res.canDelete).toBeNull();
    expect((await mod.agent.get(`${BASE}/${quiet.id}/media`)).body.canDelete).toMatch(/permission/);
  });

  it('404s an unknown conversation', async () => {
    expect((await owner.agent.get(`${BASE}/999999/overview`)).status).toBe(404);
  });
});

describe('member removal', () => {
  it('a mod cannot remove an admin', async () => {
    const res = await mod.agent.delete(`${BASE}/${grp.id}/members/${admin.user.id}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('You cannot act on this user');
  });

  it('nobody removes members from a global channel or a DM', async () => {
    const g = await owner.agent.delete(`${BASE}/${general}/members/${dave.user.id}`);
    expect(g.status).toBe(403);
    expect(g.body.error).toMatch(/#general/);
    expect((await owner.agent.delete(`${BASE}/${suggestions}/members/${dave.user.id}`)).status).toBe(403);
    expect((await owner.agent.delete(`${BASE}/${dm.id}/members/${bob.user.id}`)).status).toBe(400);
  });

  it('a mod with edit_users removes a plain member; it is audited and ownership passes on', async () => {
    const res = await mod.agent.delete(`${BASE}/${grp.id}/members/${carol.user.id}`).send({ reason: 'asked to leave' });
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(grp.id, carol.user.id)).toBeUndefined();
    const row = db.prepare(`SELECT details FROM audit_log WHERE action = 'conversation.member_remove' ORDER BY id DESC LIMIT 1`).get();
    expect(JSON.parse(row.details)).toMatchObject({ userId: carol.user.id, reason: 'asked to leave' });
    // Removing the owner hands ownership to the next member.
    expect((await owner.agent.delete(`${BASE}/${grp.id}/members/${alice.user.id}`)).status).toBe(200);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ? AND role = 'owner'`).get(grp.id).n).toBe(1);
  });

  it('needs edit_users', async () => {
    const before = getSetting('role_permissions');
    setSetting('role_permissions', { ...before, mod: before.mod.filter((k) => k !== 'edit_users') });
    try {
      const res = await mod.agent.delete(`${BASE}/${grp.id}/members/${bob.user.id}`);
      expect(res.status).toBe(403);
      expect(res.body.permission).toBe('edit_users');
    } finally {
      setSetting('role_permissions', before);
    }
  });
});

describe('staff settings and delete', () => {
  it('renames, sets slow mode and clears the photo, each audited', async () => {
    db.prepare('UPDATE conversations SET avatar_url = ? WHERE id = ?').run(`/uploads/${'b'.repeat(32)}.png`, quiet.id);
    const res = await admin.agent.patch(`${BASE}/${quiet.id}`).send({ name: 'Calm room', slowModeSeconds: 30, clearPhoto: true });
    expect(res.status).toBe(200);
    expect(res.body.changes).toEqual(['name', 'slowMode', 'photo']);
    expect(db.prepare('SELECT name, slow_mode_seconds, avatar_url FROM conversations WHERE id = ?').get(quiet.id))
      .toEqual({ name: 'Calm room', slow_mode_seconds: 30, avatar_url: null });
    const acts = db.prepare(`SELECT action FROM audit_log WHERE target_type = 'conversation' AND target_id = ? AND action LIKE 'conversation.%'`)
      .all(quiet.id).map((r) => r.action);
    expect(acts).toEqual(expect.arrayContaining(['conversation.rename', 'conversation.slow_mode', 'conversation.photo_clear']));
  });

  it('slow mode works on global channels but they cannot be renamed', async () => {
    expect((await owner.agent.patch(`${BASE}/${general}`).send({ slowModeSeconds: 15 })).status).toBe(200);
    expect((await owner.agent.patch(`${BASE}/${general}`).send({ name: 'random' })).status).toBe(403);
    expect((await owner.agent.patch(`${BASE}/${dm.id}`).send({ slowModeSeconds: 5 })).status).toBe(400);
  });

  it('settings need manage_settings', async () => {
    const res = await mod.agent.patch(`${BASE}/${quiet.id}`).send({ slowModeSeconds: 0 });
    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('manage_settings');
  });

  it('global channels can never be deleted', async () => {
    for (const id of [general, suggestions]) {
      const res = await owner.agent.delete(`${BASE}/${id}`).send({ confirm: 'delete', reason: 'testing guard' });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/cannot be deleted/);
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE is_global = 1').get().n).toBe(4);
  });

  it('delete needs the typed phrase, a reason and the right permissions', async () => {
    expect((await mod.agent.delete(`${BASE}/${quiet.id}`).send({ confirm: 'Calm room', reason: 'cleanup' })).status).toBe(403);
    expect((await admin.agent.delete(`${BASE}/${quiet.id}`).send({ confirm: 'Quiet room', reason: 'cleanup' })).status).toBe(400);
    expect((await admin.agent.delete(`${BASE}/${quiet.id}`).send({ confirm: 'Calm room' })).status).toBe(400);
    const res = await admin.agent.delete(`${BASE}/${quiet.id}`).send({ confirm: 'Calm room', reason: 'cleanup' });
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(quiet.id)).toBeUndefined();
    const row = db.prepare(`SELECT details FROM audit_log WHERE action = 'conversation.delete' AND target_id = ?`).get(quiet.id);
    expect(JSON.parse(row.details)).toMatchObject({ name: 'Calm room', reason: 'cleanup' });
  });

  it('a DM is deleted with the phrase "delete"', async () => {
    const ov = (await owner.agent.get(`${BASE}/${dm.id}/overview`)).body;
    expect(ov.deletePhrase).toBe('delete');
    expect((await owner.agent.delete(`${BASE}/${dm.id}`).send({ confirm: 'delete', reason: 'cleanup' })).status).toBe(200);
  });
});

describe('permission gating', () => {
  it('plain users and staff without view_conversations are refused', async () => {
    const urls = [`${BASE}/browse`, `${BASE}/${grp.id}/overview`, `${BASE}/${grp.id}/members`, `${BASE}/${grp.id}/media`,
      `${BASE}/${grp.id}/moderation`, `${BASE}/${grp.id}/find`, `${BASE}/${grp.id}/at?t=0`];
    for (const url of urls) expect((await bob.agent.get(url)).status).toBe(403);
    const before = getSetting('role_permissions');
    setSetting('role_permissions', { ...before, mod: before.mod.filter((k) => k !== 'view_conversations') });
    try {
      for (const url of urls) {
        const res = await mod.agent.get(url);
        expect(res.status).toBe(403);
        expect(res.body.permission).toBe('view_conversations');
      }
    } finally {
      setSetting('role_permissions', before);
    }
    expect((await bob.agent.patch(`${BASE}/${grp.id}`).send({ slowModeSeconds: 1 })).status).toBe(403);
    expect((await bob.agent.delete(`${BASE}/${grp.id}`).send({ confirm: 'Book club' })).status).toBe(403);
  });

  it('signed-out requests get 401', async () => {
    const { default: request } = await import('supertest');
    expect((await request(app).get(`${BASE}/browse`)).status).toBe(401);
  });
});
