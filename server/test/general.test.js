import { describe, it, expect } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db, ensureGlobalConversation, globalConversationId } from '../src/db.js';

const app = createApp();

const list = async (u) => (await u.agent.get('/api/conversations')).body.conversations;
const generalOf = async (u) => (await list(u)).find((c) => c.globalKind === 'general');
const boxOf = async (u) => (await list(u)).find((c) => c.globalKind === 'suggestions');
const setRole = (u, role) => db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, u.user.id);

describe('#general', () => {
  it('both site-wide channels exist, once each, with the right settings', async () => {
    const a = await makeUser(app, { prefix: 'ga' });
    const rows = db.prepare('SELECT * FROM conversations WHERE is_global = 1 ORDER BY id').all();
    expect(rows.map((r) => r.global_kind).sort()).toEqual(['court', 'general', 'mods', 'suggestions']);
    const g = await generalOf(a);
    expect(g).toMatchObject({ name: 'general', type: 'group', isGlobal: true, globalKind: 'general', slowModeSeconds: 5, notify: 'mentions', members: [] });
    expect(g.topic).toBe('Hang out and say hi 👋');
    expect((await boxOf(a)).globalKind).toBe('suggestions');
    // idempotent: booting again changes nothing
    const before = db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n;
    ensureGlobalConversation();
    expect(db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n).toBe(before);
    // unique per kind
    expect(() => db.prepare("INSERT INTO conversations (type, name, created_at, updated_at, is_global, global_kind) VALUES ('group', 'x', 1, 1, 1, 'general')").run()).toThrow();
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    expect(db.prepare('SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ?').get(g.id).n).toBe(users);
  });

  it('a new user joins both and gets a welcome message in #general only', async () => {
    const a = await makeUser(app, { prefix: 'gb', displayName: 'Wendy' });
    const g = await generalOf(a);
    const box = await boxOf(a);
    expect(g && box).toBeTruthy();
    const msgs = (await a.agent.get(`/api/conversations/${g.id}/messages`)).body.messages;
    const welcome = msgs.find((m) => m.body === '👋 Welcome Wendy! Say hi');
    expect(welcome).toBeTruthy();
    expect(welcome.kind).toBe('system');
    const boxMsgs = (await a.agent.get(`/api/conversations/${box.id}/messages`)).body.messages;
    expect(boxMsgs.some((m) => /Welcome/.test(m.body))).toBe(false);
    // the welcome is not a "user message" for stats
    expect(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND kind = 'user'").get(a.user.id).n).toBe(0);
  });

  it('existing global rules apply to #general', async () => {
    const a = await makeUser(app, { prefix: 'gc' });
    const b = await makeUser(app, { prefix: 'gd' });
    const g = await generalOf(a);
    const leave = await a.agent.delete(`/api/conversations/${g.id}/members/${a.user.id}`);
    expect(leave.status).toBe(403);
    expect(leave.body.error).toBe('Everyone is in #general');
    expect((await a.agent.delete(`/api/conversations/${g.id}/members/${b.user.id}`)).status).toBe(403);
    expect((await a.agent.post(`/api/conversations/${g.id}/members`).send({ userIds: [b.user.id] })).status).toBe(403);
    expect((await a.agent.patch(`/api/conversations/${g.id}/members/${b.user.id}`).send({ nickname: 'x' })).status).toBe(403);
    expect((await a.agent.patch(`/api/conversations/${g.id}`).send({ name: 'Mine' })).status).toBe(403);
    expect((await a.agent.patch(`/api/conversations/${g.id}`).send({ topic: 'Mine' })).status).toBe(403);
    expect((await a.agent.patch(`/api/conversations/${g.id}`).send({ theme: 'sunset' })).status).toBe(403);
    setRole(a, 'admin');
    expect((await a.agent.patch(`/api/conversations/${g.id}`).send({ topic: 'Staff topic' })).status).toBe(200);
    setRole(a, 'user');
    db.prepare("UPDATE conversations SET topic = 'Hang out and say hi 👋' WHERE id = ?").run(g.id);
    // slow mode (5s) and @everyone disabled
    const first = await b.agent.post(`/api/conversations/${g.id}/messages`).send({ body: `hi @everyone @${a.user.username}` });
    expect(first.status).toBe(201);
    expect(first.body.message.mentions).toEqual([a.user.id]);
    expect((await b.agent.post(`/api/conversations/${g.id}/messages`).send({ body: 'again' })).status).toBe(429);
    // payload has no member list for anyone
    expect((await generalOf(b)).members).toEqual([]);
  });

  it('is excluded from shared-conversation privacy queries', async () => {
    const a = await makeUser(app, { prefix: 'ge' });
    const b = await makeUser(app, { prefix: 'gf' });
    db.prepare('UPDATE users SET discoverable = 0 WHERE id = ?').run(b.user.id);
    const res = await a.agent.get('/api/users/search').query({ q: b.user.username });
    expect(res.body.users?.map((u) => u.id) ?? []).not.toContain(b.user.id);
  });

  it('can be hidden, comes back on @mention, and notify can be changed', async () => {
    const a = await makeUser(app, { prefix: 'gg' });
    const b = await makeUser(app, { prefix: 'gh' });
    const c = await makeUser(app, { prefix: 'gi' });
    const g = await generalOf(a);
    const hide = await a.agent.patch(`/api/conversations/${g.id}/prefs`).send({ archived: true });
    expect(hide.status).toBe(200);
    expect(hide.body.conversation.archived).toBe(true);
    const mute = await a.agent.patch(`/api/conversations/${g.id}/prefs`).send({ notify: 'none' });
    expect(mute.body.conversation).toMatchObject({ notify: 'none', muted: true, archived: true });
    await c.agent.patch(`/api/conversations/${g.id}/prefs`).send({ archived: true });
    // a plain message does not bring it back
    expect((await b.agent.post(`/api/conversations/${g.id}/messages`).send({ body: 'hello all' })).status).toBe(201);
    expect((await generalOf(a)).archived).toBe(true);
    expect((await generalOf(c)).archived).toBe(true);
    // an @mention brings it back for the mentioned user only
    db.prepare("UPDATE conversation_members SET last_read_message_id = last_read_message_id WHERE conversation_id = ?").run(g.id);
    db.prepare("DELETE FROM messages WHERE conversation_id = ? AND user_id = ? AND kind = 'user'").run(g.id, b.user.id); // reset slow mode
    expect((await b.agent.post(`/api/conversations/${g.id}/messages`).send({ body: `ping @${a.user.username}` })).status).toBe(201);
    expect((await generalOf(a)).archived).toBe(false);
    expect((await generalOf(c)).archived).toBe(true);
    expect((await a.agent.patch(`/api/conversations/${g.id}/prefs`).send({ archived: false, notify: 'all' })).body.conversation.notify).toBe('all');
  });

  it('suggestion box is unaffected: any message un-archives it, still staff-only edits', async () => {
    const a = await makeUser(app, { prefix: 'gj' });
    const b = await makeUser(app, { prefix: 'gk' });
    const box = await boxOf(a);
    await a.agent.patch(`/api/conversations/${box.id}/prefs`).send({ archived: true });
    expect((await b.agent.post(`/api/conversations/${box.id}/messages`).send({ body: 'idea' })).status).toBe(201);
    expect((await boxOf(a)).archived).toBe(false);
    expect((await a.agent.delete(`/api/conversations/${box.id}/members/${a.user.id}`)).body.error).toBe('Everyone is in the suggestion box');
    expect(globalConversationId('suggestions')).toBe(box.id);
  });
});

describe('admin: reset #general', () => {
  const setup = async () => {
    const target = await makeUser(app, { prefix: 'gt' });
    const g = await generalOf(target);
    await target.agent.patch(`/api/conversations/${g.id}/prefs`).send({ archived: true, notify: 'none' });
    return { target, g };
  };

  it('shows the state in the user detail and resets it, audited', async () => {
    const { target, g } = await setup();
    const admin = await makeUser(app, { prefix: 'gad' });
    setRole(admin, 'admin');
    const detail = await admin.agent.get(`/api/admin/users/${target.user.id}`);
    expect(detail.body.general).toEqual({ hidden: true, notify: 'none' });
    const res = await admin.agent.post(`/api/admin/users/${target.user.id}/general/reset`);
    expect(res.status).toBe(200);
    expect(res.body.general).toEqual({ hidden: false, notify: 'mentions' });
    const mine = await generalOf(target);
    expect(mine).toMatchObject({ archived: false, notify: 'mentions', muted: false });
    const row = db.prepare("SELECT * FROM audit_log WHERE action = 'user.general_reset' AND target_id = ? ORDER BY id DESC").get(target.user.id);
    expect(row.admin_id).toBe(admin.user.id);
    expect(g.id).toBe(mine.id);
    expect((await admin.agent.get(`/api/admin/users/${target.user.id}`)).body.general).toEqual({ hidden: false, notify: 'mentions' });
  });

  it('follows the hierarchy and permission rules', async () => {
    const { target } = await setup();
    const plain = await makeUser(app, { prefix: 'gpl' });
    expect((await plain.agent.post(`/api/admin/users/${target.user.id}/general/reset`)).status).toBe(403);
    const adminA = await makeUser(app, { prefix: 'gaa' });
    const adminB = await makeUser(app, { prefix: 'gab' });
    setRole(adminA, 'admin');
    setRole(adminB, 'admin');
    // an admin cannot act on a peer admin, and not on themselves
    expect((await adminA.agent.post(`/api/admin/users/${adminB.user.id}/general/reset`)).status).toBe(403);
    expect((await adminA.agent.post(`/api/admin/users/${adminA.user.id}/general/reset`)).status).toBe(403);
    // the owner can act on an admin
    const owner = await makeUser(app, { prefix: 'gow' });
    setRole(owner, 'owner');
    expect((await owner.agent.post(`/api/admin/users/${adminB.user.id}/general/reset`)).status).toBe(200);
    expect((await owner.agent.post('/api/admin/users/999999/general/reset')).status).toBe(404);
    setRole(owner, 'user');
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.general_reset' AND target_id = ?").get(target.user.id).n).toBe(0);
  });
});
