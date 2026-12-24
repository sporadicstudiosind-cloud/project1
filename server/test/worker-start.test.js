// Sign-up and startup on the real Worker code (see worker-app.js).
import { beforeAll, describe, expect, it } from 'vitest';
import { workerApp } from './worker-app.js';

let w; let owner; let admin; let ann;
beforeAll(async () => { w = await workerApp(); owner = w.user('owner', 'boss'); admin = w.user('admin', 'adam'); ann = w.user('user', 'Ann'); });

describe('sign-up', () => {
  it('checks a handle without an account, cheaply', async () => {
    const ask = (n) => w.call(null, 'GET', `/api/auth/handle/${n}`);
    let r = await ask('someone_new');
    expect(r.body).toEqual({ free: true, suggestion: null }); expect(r.queries).toBeLessThanOrEqual(1);
    r = await ask('ann');
    expect(r.body.free).toBe(false); expect((await ask(r.body.suggestion)).body.free).toBe(true);
    expect((await ask('a%20b')).body).toEqual({ free: false, suggestion: null });
  });
  it('makes an account in the picked colour, once per handle', async () => {
    const body = { username: 'zoe_max', displayName: 'Zoë & Max', password: 'password-123', avatarColor: '#15803D' };
    const r = await w.call(null, 'POST', '/api/auth/register', body);
    expect(r.status).toBe(201); expect(r.body.user.avatarColor).toBe('#15803d'); expect(r.body.user.role).toBe('user');
    expect((await w.call(null, 'POST', '/api/auth/register', body)).status).toBe(409);
    expect((await w.call(null, 'POST', '/api/auth/register', { ...body, username: 'other_one', avatarColor: 'red' })).status).toBe(400);
  });
});

describe('opening the app', () => {
  it('?since= returns only the chats that changed, for two or three queries when none did', async () => {
    const chat = (name, at) => { const id = Number(w.db.prepare("INSERT INTO conversations (type, name, created_at, updated_at) VALUES ('group', ?, ?, ?)").run(name, at, at).lastInsertRowid); w.db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', 1)").run(id, ann); return id; };
    const old = chat('Old', 1000); const fresh = chat('Fresh', 5000);
    const full = await w.call(ann, 'GET', '/api/conversations');
    expect(full.body.conversations.map((c) => c.id)).toEqual(expect.arrayContaining([old, fresh])); expect(full.body.at).toBeGreaterThan(5000);
    expect((await w.call(ann, 'GET', '/api/conversations?since=2000')).body.conversations.map((c) => c.id)).toContain(fresh);
    expect((await w.call(ann, 'GET', '/api/conversations?since=2000')).body.conversations.map((c) => c.id)).not.toContain(old);
    const none = await w.call(ann, 'GET', `/api/conversations?since=${full.body.at + 60_000}`);
    expect(none.body.conversations).toEqual([]); expect(none.queries).toBeLessThanOrEqual(3);
  });
  it('tells the owner, and nobody else, how many requests wait', async () => {
    await w.call(owner, 'PUT', '/api/admin/x/owner/approval', { kinds: ['ban'] });
    await w.call(admin, 'PATCH', `/api/admin/users/${ann}`, { banned: true, reason: 'spamming links' });
    expect((await w.call(owner, 'GET', '/api/auth/me')).body.staffWaiting).toBe(1);
    expect((await w.call(admin, 'GET', '/api/auth/me')).body.staffWaiting).toBeUndefined();
  });
});
