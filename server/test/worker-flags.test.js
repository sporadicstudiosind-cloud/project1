import { beforeEach, describe, expect, it } from 'vitest';
import { workerApp } from './worker-app.js';

// Who may dismiss whose flags, and people the owner lets skip the AI check.
describe('flags', () => {
  let w, owner, a, b, mod, bob, t = 1;
  const flag = (user, source = 'ai', status = 'open') => Number(w.db.prepare(`INSERT INTO moderation_flags (user_id, message_body, categories, severity, reason, source, status, created_at)
    VALUES (?, 'x', '[]', 'medium', '', ?, ?, ?)`).run(user, source, status, t++).lastInsertRowid);
  const review = (as, id, action = 'dismiss') => w.call(as, 'POST', `/api/admin/flags/${id}/review`, { action }).then((r) => r.status);
  const status = (id) => w.db.prepare('SELECT status FROM moderation_flags WHERE id = ?').get(id).status;
  beforeEach(async () => { w = await workerApp(); owner = w.user('owner'); a = w.user('admin'); b = w.user('admin'); mod = w.user('mod'); bob = w.user(); });

  it('an admin dismisses their own flags and those of other admins', async () => {
    const [own, peer] = [flag(a), flag(b, 'report')];
    expect([await review(a, own, 'uphold'), await review(a, peer, 'uphold')]).toEqual([403, 403]);
    expect([await review(a, own), await review(a, peer)]).toEqual([200, 200]);
    expect([own, peer].map(status)).toEqual(['dismissed', 'dismissed']);
  });

  it('but not a report about themselves, a flag already upheld, or one on the owner; mods stay as they were', async () => {
    expect(await review(a, flag(a, 'report'))).toBe(403);
    expect(await review(b, flag(a, 'ai', 'upheld'))).toBe(403);
    expect(await review(a, flag(owner))).toBe(403);
    expect([await review(mod, flag(mod)), await review(mod, flag(a)), await review(mod, flag(bob))]).toEqual([403, 403, 200]);
    const mixed = [flag(a), flag(a, 'report'), flag(bob)];
    expect((await w.call(a, 'POST', '/api/admin/flags/bulk-review', { ids: mixed, action: 'dismiss' })).status).toBe(200);
    expect(mixed.map(status)).toEqual(['dismissed', 'open', 'dismissed']);
    const can = Object.fromEntries((await w.call(a, 'GET', '/api/admin/queue')).body.groups.map((g) => [g.user.id, [g.can.review, g.can.dismiss]]));
    expect(can[a]).toEqual([false, true]); expect(can[owner]).toEqual([false, false]);
  });

  it('only the owner lets someone skip the AI check, and their waiting messages leave the queue', async () => {
    const conv = Number(w.db.prepare("INSERT INTO conversations (type, name, created_by, created_at, updated_at) VALUES ('group', 'g', ?, 1, 1)").run(bob).lastInsertRowid);
    const waiting = (u) => Number(w.db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, moderation_status) VALUES (?, ?, 'some words here', 1, 'pending')").run(conv, u).lastInsertRowid);
    const [m1, m2] = [waiting(bob), waiting(mod)];
    const state = (id) => w.db.prepare('SELECT moderation_status AS s FROM messages WHERE id = ?').get(id).s;
    const path = `/api/admin/x/owner/users/${bob}/ai-exempt`;
    expect((await w.call(a, 'POST', path, { on: true })).status).toBe(403);
    expect((await w.call(owner, 'POST', path, { on: true })).status).toBe(200);
    expect([state(m1), state(m2)]).toEqual(['skipped', 'pending']);
    expect((await w.call(owner, 'GET', '/api/admin/x/owner')).body.aiExempt.map((u) => u.id)).toEqual([bob]);
    expect((await w.call(owner, 'GET', `/api/admin/users/${bob}`)).body.user.aiExempt).toBe(true);
    const { queueModeration } = await import('../../worker/src/moderation.ts');
    const env = { ...w.env, GROQ_API_KEY: 'test' };
    const m3 = Number(w.db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES (?, ?, 'more words here', 1)").run(conv, bob).lastInsertRowid);
    await queueModeration(env, m3); expect(state(m3)).toBe('skipped');
    expect((await w.call(owner, 'POST', path, { on: false })).status).toBe(200);
    expect((await w.call(owner, 'GET', '/api/admin/x/owner')).body.aiExempt).toEqual([]);
    await queueModeration(env, m3); expect(state(m3)).toBe('pending');
  });
});
