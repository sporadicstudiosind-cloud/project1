import { beforeEach, describe, expect, it, vi } from 'vitest';
import { workerApp } from './worker-app.js';

// Home blocks from the server (worker/src/routes/home.ts): what is popular, what is new and pictures, never anything
// hidden, deleted, blocked or from a chat the viewer is not in.
describe('home feed', () => {
  let w, me, ann, bob, general;
  const msg = (conv, user, body, extra = {}) => Number(w.db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind, attachment_url, attachment_type) VALUES (?, ?, ?, ?, 'user', ?, ?)").run(conv, user, body, Date.now(), extra.url ?? null, extra.type ?? null).lastInsertRowid);
  const react = (id, ...us) => us.forEach((u) => w.db.prepare("INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, 'x', 1)").run(id, u));
  const chat = (...us) => { const id = Number(w.db.prepare("INSERT INTO conversations (type, name, created_at, updated_at) VALUES ('group', 'g', 1, 1)").run().lastInsertRowid); us.forEach((u) => w.db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, 1)').run(id, u)); return id; };
  beforeEach(async () => {
    vi.resetModules(); // the shared parts are cached for minutes
    w = await workerApp(); me = w.user(); ann = w.user(); bob = w.user();
    general = w.db.prepare("SELECT id FROM conversations WHERE global_kind = 'general'").get().id;
  });

  it('shows liked #general messages, and drops deleted and blocked ones even from the cache', async () => {
    const a = msg(general, ann, 'funny'), b = msg(general, bob, 'funnier'); msg(general, bob, 'nobody cared');
    react(a, bob); react(b, ann, me);
    const get = async () => (await w.call(me, 'GET', '/api/home/feed?want=general')).body;
    expect((await get()).general.items.map((x) => x.id)).toEqual([b, a]);
    expect((await get()).happening).toBeNull();
    w.db.prepare('UPDATE messages SET deleted_at = 1 WHERE id = ?').run(b);
    expect((await get()).general.items.map((x) => x.id)).toEqual([a]);
    w.db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, 1)').run(me, ann);
    expect((await get()).general.items).toEqual([]);
  });

  it('shows new people, one badge line each and announcements, but not people who opted out of being found', async () => {
    w.db.prepare('UPDATE users SET discoverable = 0 WHERE id = ?').run(bob);
    for (const [ref, at] of [['peach', 5000], ['glacier', 1000]]) for (const u of [ann, bob]) w.db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'achievement', ?, 25, ?)").run(u, ref, Date.now() - at);
    w.db.prepare("INSERT INTO announcements (author_id, title, body, created_at) VALUES (?, 'Hi all', 'x', ?)").run(ann, Date.now());
    const { happening } = (await w.call(me, 'GET', '/api/home/feed?want=happening')).body;
    expect(happening.some((e) => e.user?.id === bob)).toBe(false);
    expect(happening.filter((e) => e.kind === 'badge')).toMatchObject([{ user: { id: ann }, badge: { more: 1 } }]);
    expect(happening.find((e) => e.kind === 'news').title).toBe('Hi all');
  });

  it('shows pictures from my own chats only', async () => {
    const mine = chat(me, ann), theirs = chat(ann, bob);
    const p = msg(mine, ann, '', { url: '/uploads/a.png', type: 'image/png' });
    msg(mine, ann, '', { url: '/uploads/v.webm', type: 'audio/webm' }); msg(theirs, ann, '', { url: '/uploads/b.png', type: 'image/png' });
    const res = await w.call(me, 'GET', '/api/home/feed?want=photos');
    expect(res.body.photos.map((x) => x.id)).toEqual([p]);
    expect((await w.call(null, 'GET', '/api/home/feed')).status).toBe(401);
  });

  it('saves the layout with the account and refuses junk', async () => {
    const save = (homeBlocks) => w.call(me, 'PATCH', '/api/users/me', { prefs: { homeBlocks } });
    expect((await save(['recent:h', '-shop', 'general'])).body.user.prefs.homeBlocks).toEqual(['recent:h', '-shop', 'general']);
    expect((await save(['<b>'])).status).toBe(400);
  });
});
