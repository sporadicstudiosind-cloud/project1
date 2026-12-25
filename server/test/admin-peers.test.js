import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db, now, globalConversationId } from '../src/db.js';

// Admins never act on each other (or on the owner), and mods never act on admins: every staff action on the account and
// on their messages is refused. Only the owner can. The first account is the owner.
const app = createApp();
let owner; let adminA; let adminB; let mod; let plain; let general;
const post = async (u, body) => (await u.agent.post(`/api/conversations/${general}/messages`).send({ body })).body.message.id;
const flag = (userId, messageId, source = 'report') => Number(db.prepare(`INSERT INTO moderation_flags (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, status, created_at)
  VALUES (?, ?, ?, 'placeholder', '[]', 'medium', '', ?, 'open', ?)`).run(messageId, userId, general, source, now()).lastInsertRowid);

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'apo' });
  adminA = await makeUser(app, { prefix: 'apa' });
  adminB = await makeUser(app, { prefix: 'apb' });
  mod = await makeUser(app, { prefix: 'apm' });
  plain = await makeUser(app, { prefix: 'app' });
  general = globalConversationId('general');
  for (const [u, role] of [[adminA, 'admin'], [adminB, 'admin'], [mod, 'mod']]) {
    expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  }
});

const accountActions = (actor, id) => {
  const at = (p) => `/api/admin/users/${id}${p}`;
  return {
    ban: () => actor.agent.patch(at('')).send({ banned: true, reason: 'testing' }),
    suspend: () => actor.agent.patch(at('')).send({ suspendedUntil: Date.now() + 3600e3, reason: 'testing' }),
    demote: () => actor.agent.patch(at('')).send({ role: 'user' }),
    rename: () => actor.agent.patch(at('')).send({ displayName: 'Changed' }),
    'reset strikes': () => actor.agent.patch(at('')).send({ resetStrikes: true }),
    logout: () => actor.agent.post(at('/logout-all')).send({}),
    'reset password': () => actor.agent.post(at('/reset-password')).send({ newPassword: 'changed-pass-1' }),
    warn: () => actor.agent.post(at('/notes')).send({ kind: 'warning', body: 'testing' }),
    note: () => actor.agent.post(at('/notes')).send({ kind: 'note', body: 'testing' }),
    'bulk ban': () => actor.agent.post('/api/admin/users/bulk').send({ ids: [plain.user.id, id], action: 'ban', reason: 'testing' }),
    'bulk logout': () => actor.agent.post('/api/admin/users/bulk').send({ ids: [id], action: 'logout' }),
    'device ban': () => actor.agent.post(at('/device-ban')).send({ reason: 'testing' }),
    delete: () => actor.agent.delete(at('')).send({ reason: 'testing' }),
  };
};

describe('admins and their peers', () => {
  it('an admin cannot do anything to another admin or the owner', async () => {
    for (const target of [adminB, owner]) {
      for (const [name, run] of Object.entries(accountActions(adminA, target.user.id))) expect([name, (await run()).status]).toEqual([name, 403]);
    }
    expect(db.prepare('SELECT role, banned_at, suspended_until FROM users WHERE id = ?').get(adminB.user.id)).toMatchObject({ role: 'admin', banned_at: null, suspended_until: null });
    expect(db.prepare('SELECT banned_at FROM users WHERE id = ?').get(plain.user.id).banned_at).toBeNull(); // the mixed bulk request did nothing
  });

  it("nor hide or delete each other's messages, or rule on reports about them", async () => {
    for (const [actor, target] of [[adminA, adminB], [adminA, owner], [mod, adminB]]) {
      const id = await post(target, `hello from ${target.user.id}`);
      const f = flag(target.user.id, id);
      expect((await actor.agent.post(`/api/admin/messages/${id}/hide`).send({ hidden: true })).status).toBe(403);
      expect((await actor.agent.delete(`/api/admin/messages/${id}`)).status).toBe(403);
      expect((await actor.agent.post(`/api/admin/flags/${f}/review`).send({ action: 'uphold' })).status).toBe(403);
      if (target === owner || actor === mod) expect((await actor.agent.post('/api/admin/flags/bulk-review').send({ ids: [f], action: 'dismiss' })).status).toBe(403);
      expect(db.prepare('SELECT deleted_at, hidden_at FROM messages WHERE id = ?').get(id)).toEqual({ deleted_at: null, hidden_at: null });
    }
  });

  it('an admin dismisses flags about themselves and other admins, but not upheld ones', async () => {
    const status = (id) => db.prepare('SELECT status FROM moderation_flags WHERE id = ?').get(id).status;
    const own = flag(adminA.user.id, await post(adminA, 'mine'), 'ai');
    const report = flag(adminA.user.id, await post(adminA, 'mine too'));
    const peer = flag(adminB.user.id, await post(adminB, 'theirs'));
    const upheld = flag(adminA.user.id, await post(adminA, 'ruled'), 'ai');
    expect((await owner.agent.post(`/api/admin/flags/${upheld}/review`).send({ action: 'uphold' })).status).toBe(200);
    expect((await adminA.agent.post(`/api/admin/flags/${upheld}/review`).send({ action: 'dismiss' })).status).toBe(403);
    expect((await adminA.agent.post(`/api/admin/flags/${own}/review`).send({ action: 'uphold' })).status).toBe(403);
    expect((await adminA.agent.post('/api/admin/flags/bulk-review').send({ ids: [own, report], action: 'dismiss' })).status).toBe(200);
    expect((await adminA.agent.post(`/api/admin/flags/${peer}/review`).send({ action: 'dismiss' })).status).toBe(200);
    expect([own, report, peer].map(status)).toEqual(['dismissed', 'open', 'dismissed']);
  });

  it('a report about yourself is cleared by someone else', async () => {
    const f = flag(adminA.user.id, await post(adminA, 'my own'));
    expect((await adminA.agent.post(`/api/admin/flags/${f}/review`).send({ action: 'dismiss' })).status).toBe(403);
    expect((await owner.agent.post(`/api/admin/flags/${f}/review`).send({ action: 'dismiss' })).status).toBe(200);
  });

  it('people below still get moderated as before, and the owner reaches admins', async () => {
    for (const author of [plain, mod]) {
      const id = await post(author, `from ${author.user.id}`);
      expect((await adminA.agent.post(`/api/admin/messages/${id}/hide`).send({ hidden: true })).status).toBe(200);
      expect((await adminA.agent.delete(`/api/admin/messages/${id}`)).status).toBe(204);
    }
    const id = await post(adminB, 'owner removes this');
    expect((await owner.agent.delete(`/api/admin/messages/${id}`)).status).toBe(204);
    expect((await owner.agent.patch(`/api/admin/users/${adminB.user.id}`).send({ banned: true, reason: 'testing' })).status).toBe(200);
  });
});
