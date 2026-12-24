import { beforeEach, describe, expect, it } from 'vitest';
import { workerApp } from './worker-app.js';

// Viewing the app as someone (worker/src/view-as.ts): their own pages, reading only.
describe('view as', () => {
  let w, owner, admin, mod, bob;
  const as = (who, id, method, path, body) => w.call(who, method, path, body, { 'x-view-as': String(id) });
  const total = () => Object.fromEntries(['credit_ledger', 'loot', 'users', 'kv_cache', 'conversation_members', 'device_links'].map((t) => [t, w.db.prepare(`SELECT * FROM ${t}`).all().map((x) => ({ ...x }))]));
  beforeEach(async () => { w = await workerApp(); owner = w.user('owner'); admin = w.user('admin'); mod = w.user('mod'); bob = w.user(); });

  it('answers as the person and changes nothing, even on pages that hand things out', async () => {
    w.db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'grant', 'z', 1234, 1)").run(bob);
    w.db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, 1)').run(bob, mod);
    await w.call(owner, 'GET', '/api/blocks'); // the site's own settings cache fills on any first request
    const before = total();
    const res = await as(owner, bob, 'GET', '/api/referrals');
    expect(res.status).toBe(200); expect(res.body.credits).toBe(1234);
    expect((await as(owner, bob, 'GET', '/api/blocks')).body.users.map((u) => u.id)).toEqual([mod]);
    for (const p of ['loot', 'themes', 'folders', 'announcements', 'home/feed?want=general,happening,photos', 'users/suggested', `users/${mod}`]) expect([p, (await as(owner, bob, 'GET', `/api/${p}`)).status]).toEqual([p, 200]);
    expect(total()).toEqual(before);
    expect((await w.call(owner, 'GET', '/api/blocks')).body.users).toEqual([]); // without the header it is me again
  });

  it('refuses every write, private pages and everything else', async () => {
    expect((await as(owner, bob, 'POST', '/api/folders', { name: 'x' })).status).toBe(403);
    expect((await as(owner, bob, 'PATCH', '/api/users/me', { bio: 'x' })).status).toBe(403);
    for (const p of ['auth/me', 'bookmarks', 'stars', 'scheduled', 'conversations', 'admin/users']) expect([p, (await as(owner, bob, 'GET', `/api/${p}`)).status]).toEqual([p, 403]);
  });

  it('needs the permission and a higher rank', async () => {
    expect((await as(bob, mod, 'GET', '/api/referrals')).status).toBe(403);
    expect((await as(mod, bob, 'GET', '/api/referrals')).status).toBe(403);
    expect((await as(admin, bob, 'GET', '/api/referrals')).status).toBe(403); // off for admins until the owner turns it on
    expect((await as(admin, owner, 'GET', '/api/referrals')).status).toBe(403);
    const start = await w.call(owner, 'GET', `/api/admin/conversations/view-as/${bob}`);
    expect(start.body.full).toBe(true); expect(start.body.user.id).toBe(bob);
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.view_as' AND target_id = ?").get(bob).n).toBe(1);
  });
});
