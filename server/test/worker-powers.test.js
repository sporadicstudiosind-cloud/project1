// The owner's powers, on the real Worker code (see worker-app.js).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { workerApp } from './worker-app.js';

let w; let owner; let admin; let mod; let ann; let bob; let chat;
const role = (id) => w.db.prepare('SELECT role FROM users WHERE id = ?').get(id).role;
const banned = (id) => w.db.prepare('SELECT banned_at FROM users WHERE id = ?').get(id).banned_at != null;
const say = (as, body, conv = chat) => w.call(as, 'POST', `/api/conversations/${conv}/messages`, { body });
const lastAudit = (action) => w.db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id DESC').get(action);
const own = (method, path, body, as = owner) => w.call(as, method, `/api/admin/x/owner${path}`, body);

beforeAll(async () => { w = await workerApp(); });
beforeEach(() => {
  owner ??= w.user('owner', 'boss');
  admin = w.user('admin'); mod = w.user('mod'); ann = w.user('user'); bob = w.user('user');
  chat = Number(w.db.prepare("INSERT INTO conversations (type, name, created_at, updated_at) VALUES ('group', 'Club', 1, 1)").run().lastInsertRowid);
  for (const id of [owner, admin, mod, ann, bob]) w.db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', 1)").run(chat, id);
  w.sent.length = 0; w.onlineIds.clear();
});

describe('who may use them', () => {
  it('nobody but the owner, even an admin', async () => {
    for (const as of [admin, mod, ann]) {
      expect((await own('GET', '', undefined, as)).status).toBe(403);
      expect((await own('POST', `/users/${mod}/freeze`, { on: true }, as)).status).toBe(403);
      expect((await own('POST', `/users/${ann}/lend`, { perm: 'ban_users', minutes: 5 }, as)).status).toBe(403);
      expect((await own('POST', '/rain', { amount: 5 }, as)).status).toBe(403);
      expect((await own('PUT', '/approval', { kinds: ['ban'] }, as)).status).toBe(403);
    }
  });
  it('never works on the owner', async () => {
    expect((await own('POST', `/users/${owner}/freeze`, { on: true })).status).toBe(400);
  });
});

describe('pausing', () => {
  it('stops every staff power at once, keeps the role, and comes back', async () => {
    expect((await w.call(admin, 'GET', '/api/admin/users')).status).toBe(200);
    expect((await own('POST', `/users/${admin}/freeze`, { on: true })).status).toBe(200);
    expect(role(admin)).toBe('admin');
    expect((await w.call(admin, 'GET', '/api/admin/users')).status).toBe(403);
    expect((await w.call(admin, 'PATCH', `/api/admin/users/${ann}`, { banned: true, reason: 'because' })).status).toBe(403);
    expect(banned(ann)).toBe(false);
    // Powers that look at the role instead of the permission list are gone too.
    const m = await say(ann, 'hello there');
    expect((await w.call(admin, 'DELETE', `/api/conversations/${chat}/messages/${m.body.message.id}`)).status).toBe(403);
    const me = (await w.call(admin, 'GET', '/api/auth/me')).body.user;
    expect(me.permissions).toEqual([]); expect(me.powersFrozen).toBe(true);
    expect(w.staffFlags[admin]).toBe(false);
    // They can still chat, and a mod cannot touch them meanwhile.
    expect((await say(admin, 'still here')).status).toBe(201);
    expect((await w.call(mod, 'POST', `/api/admin/x/users/${admin}/sanction`, { kind: 'mute', minutes: 5, reason: 'nope' })).status).toBe(403);
    await own('POST', `/users/${admin}/freeze`, { on: false });
    expect((await w.call(admin, 'GET', '/api/admin/users')).status).toBe(200);
  });
  it('pauses all staff at once, but not the owner or members', async () => {
    const r = await own('POST', '/freeze-all', { on: true });
    expect(r.status).toBe(200);
    for (const id of [admin, mod]) expect((await w.call(id, 'GET', '/api/admin/users')).status).toBe(403);
    expect((await w.call(owner, 'GET', '/api/admin/users')).status).toBe(200);
    expect(w.db.prepare('SELECT powers_frozen_at AS f FROM users WHERE id = ?').get(ann).f).toBeNull();
    await own('POST', '/freeze-all', { on: false });
    expect((await w.call(mod, 'GET', '/api/admin/users')).status).toBe(200);
  });
});

describe('lending', () => {
  it('works until the time is up, by rank for staff', async () => {
    const ban = () => w.call(mod, 'POST', `/api/admin/x/users/${ann}/sanction`, { kind: 'ban', minutes: 60, reason: 'spamming' });
    expect((await ban()).status).toBe(403);
    const r = await own('POST', `/users/${mod}/lend`, { perm: 'ban_users', minutes: 60 });
    expect(r.body.loans).toHaveLength(1);
    expect((await w.call(mod, 'POST', `/api/admin/x/users/${admin}/sanction`, { kind: 'ban', minutes: 60, reason: 'spamming' })).status).toBe(403);
    expect((await ban()).status).toBe(201);
    w.db.prepare('UPDATE users SET lent_json = ? WHERE id = ?').run(JSON.stringify([{ perm: 'ban_users', until: Date.now() - 1 }]), mod);
    expect((await w.call(mod, 'POST', `/api/admin/x/users/${bob}/sanction`, { kind: 'ban', minutes: 60, reason: 'spamming' })).status).toBe(403);
  });
  it('lets a plain member use it on members only, and can be taken back', async () => {
    await own('POST', `/users/${ann}/lend`, { perm: 'mute_users', minutes: 30 });
    expect((await w.call(ann, 'GET', '/api/admin/users')).status).toBe(200); // somewhere to use it
    const mute = (id) => w.call(ann, 'POST', `/api/admin/x/users/${id}/sanction`, { kind: 'mute', minutes: 5, reason: 'too loud' });
    expect((await mute(mod)).status).toBe(403);
    expect((await mute(bob)).status).toBe(201);
    expect((await w.call(ann, 'PATCH', `/api/admin/users/${bob}`, { banned: true, reason: 'because' })).status).toBe(403);
    await own('POST', `/users/${ann}/lend`, { perm: 'mute_users', minutes: 0 });
    expect((await w.call(ann, 'GET', '/api/admin/users')).status).toBe(403);
    expect((await mute(bob)).status).toBe(403);
  });
  it('refuses powers that would outlast the loan', async () => {
    for (const perm of ['manage_roles', 'manage_custom_roles', 'assign_custom_roles', 'manage_permissions', 'transfer_ownership', 'nonsense']) {
      expect((await own('POST', `/users/${mod}/lend`, { perm, minutes: 5 })).status).toBe(400);
    }
  });
});

describe('undoing a day', () => {
  it('puts back bans, mutes, roles, names and hidden messages, and says what it could not', async () => {
    const m = (await say(ann, 'a perfectly nice message')).body.message.id;
    await w.call(admin, 'PATCH', `/api/admin/users/${ann}`, { banned: true, reason: 'grudge' });
    await w.call(admin, 'POST', `/api/admin/x/users/${bob}/sanction`, { kind: 'mute', minutes: 60, reason: 'grudge' });
    await w.call(admin, 'PATCH', `/api/admin/users/${mod}`, { role: 'user' });
    await w.call(admin, 'PATCH', `/api/admin/users/${bob}`, { displayName: 'Silly Name' });
    await w.call(admin, 'POST', '/api/admin/x/bulk', { action: 'purge', userIds: [ann], n: 10 });
    await w.call(admin, 'POST', `/api/admin/users/${bob}/logout-all`, {});
    expect(banned(ann)).toBe(true); expect(role(mod)).toBe('user');
    const day = (await own('GET', `/users/${admin}/day`)).body.entries;
    const ids = day.filter((e) => e.undoable).map((e) => e.id);
    expect(ids).toHaveLength(5);
    expect(day.some((e) => e.action === 'user.logout_all' && !e.undoable)).toBe(true);
    const r = await own('POST', `/users/${admin}/undo-day`, { ids });
    expect(r.body).toEqual({ done: expect.any(Array), skipped: [], more: false });
    expect(r.queries).toBeLessThan(50); // the free plan's limit per request
    expect(banned(ann)).toBe(false); expect(role(mod)).toBe('mod');
    const b = w.db.prepare('SELECT display_name, suspended_until FROM users WHERE id = ?').get(bob);
    expect(b.suspended_until).toBeNull(); expect(b.display_name).not.toBe('Silly Name');
    expect(w.db.prepare('SELECT hidden_at FROM messages WHERE id = ?').get(m).hidden_at).toBeNull();
    // A second go finds nothing left.
    expect((await own('POST', `/users/${admin}/undo-day`, { ids })).body).toEqual({ done: [], skipped: [], more: false });
  });
  it('leaves alone what somebody else has changed since', async () => {
    await w.call(admin, 'PATCH', `/api/admin/users/${mod}`, { role: 'trial' });
    await w.call(owner, 'PATCH', `/api/admin/users/${mod}`, { role: 'admin' });
    const ids = (await own('GET', `/users/${admin}/day`)).body.entries.map((e) => e.id);
    const r = (await own('POST', `/users/${admin}/undo-day`, { ids })).body;
    expect(r.done).toEqual([]); expect(r.skipped[0].why).toMatch(/changed since/);
    expect(role(mod)).toBe('admin');
  });
  it('hides a person\'s last day, and that can be undone', async () => {
    const m = (await say(ann, 'one two three')).body.message.id;
    expect((await own('POST', `/users/${ann}/hide-day`)).body.hidden).toBe(1);
    const hidden = () => w.db.prepare('SELECT hidden_at FROM messages WHERE id = ?').get(m).hidden_at;
    expect(hidden()).not.toBeNull();
    expect((await w.call(owner, 'POST', `/api/admin/x/audit/${lastAudit('messages.purge').id}/undo`)).status).toBe(200);
    expect(hidden()).toBeNull();
    expect((await w.call(owner, 'POST', `/api/admin/x/audit/${lastAudit('messages.purge').id}/undo`)).status).toBe(409);
  });
});

describe('waiting for the owner', () => {
  const waiting = async () => (await own('GET', '')).body.waiting;
  it('holds the picked kinds, runs them as the asker on yes, and drops them on no', async () => {
    await own('PUT', '/approval', { kinds: ['ban', 'role'] });
    const ask = (id) => w.call(admin, 'PATCH', `/api/admin/users/${id}`, { banned: true, reason: 'spamming links' });
    const r = await ask(ann);
    expect(r.status).toBe(403); expect(r.body.pending).toBe(true); expect(banned(ann)).toBe(false);
    expect(w.sent.some((x) => x.event === 'staff:request' && x.to[0] === owner)).toBe(true);
    expect((await ask(ann)).status).toBe(409);
    await ask(bob);
    const list = await waiting();
    expect(list).toHaveLength(2); expect(list[1].label).toMatch(/^ban /); expect(list[1].reason).toBe('spamming links');
    expect((await own('POST', `/requests/${list[1].id}`, { ok: true })).body).toEqual({ ok: true, error: null });
    expect(banned(ann)).toBe(true);
    expect(lastAudit('user.ban').admin_id).toBe(admin);
    expect((await own('POST', `/requests/${list[1].id}`, { ok: true })).status).toBe(409);
    await own('POST', `/requests/${list[0].id}`, { ok: false });
    expect(banned(bob)).toBe(false);
    // Kinds that were not picked, and the owner's own actions, go straight through.
    expect((await w.call(admin, 'POST', `/api/admin/x/users/${bob}/sanction`, { kind: 'mute', minutes: 5, reason: 'too loud' })).status).toBe(201);
    expect((await w.call(owner, 'PATCH', `/api/admin/users/${bob}`, { banned: true, reason: 'my call' })).status).toBe(200);
    await own('PUT', '/approval', { kinds: [] });
  });
  it('refuses straight away what the asker could never do, and checks again when it runs', async () => {
    await own('PUT', '/approval', { kinds: ['ban', 'role', 'site'] });
    const other = w.user('admin');
    expect((await w.call(mod, 'PATCH', `/api/admin/users/${ann}`, { banned: true, reason: 'please' })).body.pending).toBeUndefined();
    expect((await w.call(admin, 'PATCH', `/api/admin/users/${other}`, { banned: true, reason: 'rival' })).body.pending).toBeUndefined();
    await w.call(admin, 'PATCH', `/api/admin/users/${mod}`, { role: 'user' });
    const [req] = await waiting();
    await own('POST', `/users/${admin}/freeze`, { on: true }); // paused before the owner got to it
    const r = (await own('POST', `/requests/${req.id}`, { ok: true })).body;
    expect(r.ok).toBe(false); expect(role(mod)).toBe('mod');
    await own('POST', `/users/${admin}/freeze`, { on: false });
    // Site switches in the settings page wait too, and never travel with other settings (which can hold keys).
    const s = await w.call(admin, 'PATCH', '/api/admin/settings', { chats_frozen: true });
    expect(s.body.pending).toBe(true);
    expect((await w.call(admin, 'PATCH', '/api/admin/settings', { chats_frozen: true, klipy_api_key: 'abcdefgh12345678' })).status).toBe(400);
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM staff_requests WHERE body LIKE '%abcdefgh%'").get().n).toBe(0);
    await own('PUT', '/approval', { kinds: [] });
  });
});

describe('read-only chats', () => {
  it('lets everyone read, only the owner and admins write, until it is lifted', async () => {
    const mine = (await say(ann, 'before')).body.message.id;
    expect((await own('POST', `/chats/${chat}/read-only`, { on: true })).status).toBe(200);
    const r = await say(ann, 'can I talk');
    expect(r.status).toBe(403); expect(r.body.readOnly).toBe(true);
    expect((await say(mod, 'can I')).status).toBe(403);
    expect((await w.call(ann, 'POST', `/api/conversations/${chat}/polls`, { question: 'q', options: ['a', 'b'] })).status).toBe(403);
    expect((await w.call(ann, 'PATCH', `/api/conversations/${chat}/messages/${mine}`, { body: 'changed' })).status).toBe(403);
    expect((await say(admin, 'admins can')).status).toBe(201);
    expect((await say(owner, 'so can I')).status).toBe(201);
    const list = (await w.call(ann, 'GET', '/api/conversations')).body;
    expect((list.conversations ?? list).find((x) => x.id === chat).readOnly).toBe(true);
    expect((await own('GET', '')).body.readOnly).toEqual([{ id: chat, name: 'Club' }]);
    expect(w.sent.some((x) => x.event === 'chat:read-only' && x.to.includes(ann))).toBe(true);
    await own('POST', `/chats/${chat}/read-only`, { on: false });
    expect((await say(ann, 'thanks')).status).toBe(201);
  });
});

describe('fun', () => {
  it('rains credits on everyone online but the owner', async () => {
    expect((await own('POST', '/rain', { amount: 25 })).status).toBe(400);
    for (const id of [owner, ann, bob]) w.onlineIds.add(id);
    expect((await own('POST', '/rain', { amount: 25 })).body.people).toBe(2);
    const sum = (id) => w.db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM credit_ledger WHERE user_id = ?').get(id).n;
    expect([sum(ann), sum(bob), sum(owner), sum(mod)]).toEqual([25, 25, 0, 0]);
    expect((await own('POST', '/party', { kind: 'confetti' })).status).toBe(200);
    expect(w.sent.at(-1)).toMatchObject({ to: 'all', event: 'site:party', data: { kind: 'confetti' } });
  });
});
