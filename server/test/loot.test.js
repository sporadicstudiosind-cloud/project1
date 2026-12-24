import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, uniq, PASSWORD } from './helpers.js';
import { db } from '../src/db.js';
import * as node from '../src/loot.js';
import * as live from '../../worker/src/loot.ts';

// The live server's SQL (worker/src/loot.ts) runs here too, through a small stand-in for D1 on the same database.
const prep = (sql, p = []) => ({
  bind: (...x) => prep(sql, x),
  exec() { const s = db.prepare(sql); if (/^\s*SELECT/i.test(sql)) return { results: s.all(...p), meta: { changes: 0 } }; const r = s.run(...p); return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
  async all() { return this.exec(); }, async run() { return this.exec(); }, async first() { return this.exec().results[0] ?? null; },
});
const env = { DB: { prepare: (sql) => prep(sql), async batch(list) { db.exec('BEGIN'); try { const r = list.map((s) => s.exec()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } } };
const impls = {
  node,
  live: Object.fromEntries(['lootState', 'claimLoot', 'sellLoot', 'buyLoot', 'tradeSet'].map((f) => [f, (...a) => live[f](env, ...a)])),
};

let app;
beforeAll(async () => { app = createApp(); db.exec('ALTER TABLE users ADD COLUMN deleted_at INTEGER'); /* a live-server column */ await makeUser(app, { prefix: 'lootroot' }); });
const join = async (ref) => {
  const agent = request.agent(app);
  const r = await agent.post('/api/auth/register').send({ username: uniq('loot'), password: PASSWORD, ref });
  expect(r.status).toBe(201);
  return { agent, id: r.body.user.id };
};
const talk = (id, n) => { const c = db.prepare('SELECT conversation_id AS c FROM conversation_members WHERE user_id = ? LIMIT 1').get(id).c; for (let i = 0; i < n; i++) db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, 'hi', ?, 'user')").run(c, id, Date.now()); };
const give = (id, item) => Number(db.prepare('INSERT INTO loot (owner_id, item, source, created_at) VALUES (?, ?, ?, ?)').run(id, item, uniq('t'), Date.now()).lastInsertRowid);
const fund = (id, n) => db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'grant', ?, ?, 1)").run(id, uniq('g'), n);
const bal = (id) => db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM credit_ledger WHERE user_id = ?').get(id).n;
const owner = (id) => db.prepare('SELECT owner_id FROM loot WHERE id = ?').get(id).owner_id;

for (const [name, L] of Object.entries(impls)) describe(`items (${name})`, () => {
  it('gives one find a day for chatting, more for active friends, and a Legend per invite', async () => {
    const a = await join();
    expect(await L.claimLoot(a.id)).toEqual([]);
    talk(a.id, 5);
    expect(await L.claimLoot(a.id)).toHaveLength(1);
    expect(await L.claimLoot(a.id)).toHaveLength(0);
    const b = await join((await a.agent.get('/api/referrals')).body.code);
    talk(b.id, 5); await b.agent.get('/api/referrals');
    expect((await L.lootState(a.id)).ready).toBe(2);
    const got = await L.claimLoot(a.id);
    expect(got).toHaveLength(2); expect(got).toContain('crown');
    expect(await L.claimLoot(a.id)).toHaveLength(0);
    expect(await L.claimLoot(b.id)).toHaveLength(2); // today's find + one for being invited
  });

  it('moves an item and the credits together at the full price, and only once', async () => {
    const [s, b, poor] = [await join(), await join(), await join()];
    const id = give(s.id, 'duck'); fund(b.id, 250);
    const start = (await s.agent.get('/api/referrals')).body.earned, had = bal(s.id);
    expect(await L.sellLoot(s.id, id, 201)).toBe('price');
    expect(await L.sellLoot(b.id, id, 100)).toBe('gone');
    expect(await L.sellLoot(s.id, id, 100)).toBe('ok');
    expect((await L.lootState(b.id)).market).toContainEqual(expect.objectContaining({ id, price: 100, mine: false }));
    expect(await L.buyLoot(poor.id, id, 100)).toBe('poor');
    expect(await L.buyLoot(b.id, id, 1)).toBe('gone');
    expect(await L.buyLoot(s.id, id, 100)).toBe('gone');
    expect(await L.buyLoot(b.id, id, 100)).toEqual({ seller: s.id, item: 'duck' });
    expect(await L.buyLoot(b.id, id, 100)).toBe('gone');
    expect([bal(s.id), bal(b.id), bal(poor.id), owner(id)]).toEqual([had + 100, 150, 0, b.id]);
    // Sales do not count as earned, so trading with yourself cannot climb the ranks.
    expect((await s.agent.get('/api/referrals')).body.earned).toBe(start);
    // Blocked people do not see each other's items.
    const two = give(s.id, 'frog'); await L.sellLoot(s.id, two, 10);
    db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, 1)').run(s.id, b.id);
    expect((await L.lootState(b.id)).market.some((m) => m.id === two)).toBe(false);
    expect(await L.buyLoot(b.id, two, 10)).toBe('gone');
  });

  it('trades in a full set for credits and a title, using the items up', async () => {
    const a = await join();
    const ids = ['duck', 'frog', 'turtle', 'swan'].map((i) => give(a.id, i));
    await L.sellLoot(a.id, ids[3], 50);
    expect(await L.tradeSet(a.id, 'pond')).toBe(false); // one is for sale
    await L.sellLoot(a.id, ids[3], null);
    expect(await L.tradeSet(a.id, 'pond')).toBe(true);
    expect(await L.tradeSet(a.id, 'pond')).toBe(false);
    expect(bal(a.id)).toBe(80); expect(ids.map(owner)).toEqual([null, null, null, null]);
    expect((await a.agent.post('/api/referrals/item').send({ kind: 'title', id: 'pondboss' })).status).toBe(200);
    expect((await a.agent.post('/api/referrals/item').send({ kind: 'title', id: 'cadet', buy: true })).status).toBe(403);
  });
});

it('only lets people use a send effect they own, apart from the free ones', async () => {
  const a = await join();
  const conv = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'fx', memberIds: [] })).body.conversation;
  const send = (fx) => a.agent.post(`/api/conversations/${conv.id}/messages`).send({ body: uniq('fx'), fx });
  expect((await send('loud')).body.message.fx).toBe('loud');
  expect((await send('confetti')).status).toBe(403);
  expect((await send('nope')).status).toBe(400);
  db.prepare("INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'send', 'confetti', 0, 1)").run(a.id);
  expect((await send('confetti')).body.message.fx).toBe('confetti');
});
