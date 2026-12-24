import { beforeEach, describe, expect, it } from 'vitest';
import { workerApp } from './worker-app.js';

// Deleted accounts wait 7 days, hidden and locked; staff can bring them back until then (worker/src/account-holds.ts).
describe('deleted accounts on hold', () => {
  let w, owner, admin, bob, ann, g, dm;
  const row = (sql, ...p) => w.db.prepare(sql).get(...p);
  const msg = (conv, user, body) => Number(w.db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES (?, ?, ?, 5)").run(conv, user, body).lastInsertRowid);
  const chat = (type, ...ms) => { const id = Number(w.db.prepare('INSERT INTO conversations (type, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run(type, type === 'dm' ? null : 'g').lastInsertRowid); ms.forEach(([u, role], i) => w.db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(id, u, role, i + 1)); return id; };
  const role = (u) => row('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?', g, u)?.role;
  const name = (id) => row('SELECT username FROM users WHERE id = ?', id).username;
  beforeEach(async () => {
    w = await workerApp(); owner = w.user('owner'); admin = w.user('admin'); bob = w.user(); ann = w.user();
    g = chat('group', [bob, 'owner'], [ann, 'member']); dm = chat('dm', [bob, 'member'], [ann, 'member']);
  });

  it('hides, locks and lists the account, then restores all of it', async () => {
    const m = msg(g, bob, 'hello'), old = msg(g, bob, ''); w.db.prepare('UPDATE messages SET deleted_at = 7 WHERE id = ?').run(old); msg(dm, bob, 'psst');
    expect((await w.call(owner, 'DELETE', `/api/admin/users/${bob}`, { reason: 'spam' })).status).toBe(204);
    // signed out, hidden, group handed over
    expect((await w.call(bob, 'GET', '/api/auth/me')).status).toBe(401);
    expect((await w.call(ann, 'GET', `/api/users/${bob}`)).status).toBe(404);
    expect((await w.call(ann, 'GET', `/api/users/search?q=${name(bob)}`)).body.users).toEqual([]);
    const seen = (await w.call(ann, 'GET', `/api/conversations/${g}/messages`)).body.messages.find((x) => x.id === m);
    expect(seen).toMatchObject({ body: '', deleted: true });
    const mine = (await w.call(ann, 'GET', '/api/conversations')).body.conversations;
    expect(mine.find((c) => c.id === g).members.map((x) => x.id)).toEqual([ann]);
    expect(mine.find((c) => c.id === dm).members.find((x) => x.id === bob)).toMatchObject({ displayName: 'Deleted account', username: '', avatarUrl: null });
    expect(JSON.stringify(mine)).not.toContain(name(bob));
    expect(role(ann)).toBe('owner');
    expect((await w.call(owner, 'GET', '/api/admin/users')).body.users.some((u) => u.id === bob)).toBe(false);
    expect((await w.call(admin, 'POST', '/api/conversations', { type: 'dm', userId: bob })).status).toBeGreaterThanOrEqual(400);

    const { accounts } = (await w.call(owner, 'GET', '/api/admin/x/deleted')).body;
    expect(accounts).toMatchObject([{ user: { id: bob, username: name(bob) }, self: false, reason: 'spam', canAct: true }]);
    expect(Math.round((accounts[0].purgeAt - accounts[0].deletedAt) / 86400000)).toBe(7);

    expect((await w.call(ann, 'POST', `/api/admin/x/deleted/${bob}/restore`)).status).toBe(403);
    expect((await w.call(owner, 'POST', `/api/admin/x/deleted/${bob}/restore`)).status).toBe(200);
    expect((await w.call(bob, 'GET', '/api/auth/me')).status).toBe(200);
    expect(row('SELECT deleted_at FROM messages WHERE id = ?', m).deleted_at).toBeNull();
    expect(row('SELECT deleted_at FROM messages WHERE id = ?', old).deleted_at).toBe(7); // deleted before: stays deleted
    expect([role(bob), role(ann)]).toEqual(['owner', 'member']);
    expect(row("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.restore'").n).toBe(1);
  });

  it('leaves the group with the stand-in when they passed it on', async () => {
    await w.call(owner, 'DELETE', `/api/admin/users/${bob}`, { reason: 'spam' });
    w.db.prepare("UPDATE conversation_members SET role = 'member' WHERE conversation_id = ? AND user_id = ?").run(g, ann);
    w.db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', 9)").run(g, admin);
    await w.call(owner, 'POST', `/api/admin/x/deleted/${bob}/restore`);
    expect([role(bob), role(ann), role(admin)]).toEqual(['member', 'member', 'owner']);
  });

  it('keeps ranks: an admin can neither restore nor erase another admin', async () => {
    const other = w.user('admin');
    await w.call(owner, 'DELETE', `/api/admin/users/${other}`, { reason: 'spam' });
    expect((await w.call(admin, 'GET', '/api/admin/x/deleted')).body.accounts[0].canAct).toBe(false);
    expect((await w.call(admin, 'POST', `/api/admin/x/deleted/${other}/restore`)).status).toBe(403);
    expect((await w.call(admin, 'POST', `/api/admin/x/deleted/${other}/erase`, { username: name(other) })).status).toBe(403);
  });

  it('erases early only with the name typed, and by itself after 7 days', async () => {
    const m = msg(g, bob, 'hello'); const username = name(bob);
    await w.call(owner, 'DELETE', `/api/admin/users/${bob}`, { reason: 'spam' });
    expect((await w.call(owner, 'POST', `/api/admin/x/deleted/${bob}/erase`, { username: 'nope' })).status).toBe(400);
    const { accountPurgeTick } = await import('../../worker/src/account-purge.ts');
    await accountPurgeTick(w.env);
    expect(row('SELECT id FROM users WHERE id = ?', bob)).toBeTruthy();
    w.db.prepare('UPDATE account_holds SET purge_at = 1').run();
    await accountPurgeTick(w.env);
    expect(row('SELECT id FROM users WHERE id = ?', bob)).toBeFalsy();
    expect(row('SELECT id FROM messages WHERE id = ?', m)).toBeFalsy();
    expect(row('SELECT id FROM conversations WHERE id = ?', dm)).toBeFalsy(); // only they ever wrote there (nobody did)
    expect(row('SELECT id FROM conversations WHERE id = ?', g)).toBeTruthy();
    expect(row('SELECT COUNT(*) AS n FROM account_holds').n).toBe(0);

    await w.call(owner, 'DELETE', `/api/admin/users/${ann}`, { reason: 'spam' });
    expect((await w.call(owner, 'POST', `/api/admin/x/deleted/${ann}/erase`, { username: name(ann) })).status).toBe(200);
    expect(row('SELECT id FROM users WHERE id = ?', ann)).toBeFalsy();
    expect(username).toBeTruthy();
  });

  it('a person can delete their own account, cannot sign back in, and is told until when', async () => {
    const reg = await w.call(null, 'POST', '/api/auth/register', { username: 'leaving_', password: 'password-123' });
    const id = reg.body.user.id;
    expect((await w.call(id, 'DELETE', '/api/auth/account', { password: 'password-123' })).status).toBe(204);
    const login = await w.call(null, 'POST', '/api/auth/login', { username: 'leaving_', password: 'password-123' });
    expect(login.status).toBe(403); expect(login.body.error).toMatch(/was deleted.*bring it back until/);
    expect((await w.call(null, 'POST', '/api/auth/login', { username: 'leaving_', password: 'wrong-password' })).body.error).toBe('Invalid username or password');
    expect((await w.call(null, 'POST', '/api/auth/register', { username: 'leaving_', password: 'password-123' })).status).toBe(409);
    expect((await w.call(owner, 'GET', '/api/admin/x/deleted')).body.accounts).toMatchObject([{ self: true, by: null }]);
  });
});
