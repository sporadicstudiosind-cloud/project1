import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';
import { clearGraphCache } from '../src/routes/graph.js';
import { setSetting } from '../src/settings.js';
import { defaultRolePermissions } from '../src/permissions.js';
// The algorithms run in the browser; this is the exact module the admin page imports.
import { combine, louvain, betweenness, degrees, reciprocity, modularity, topThreshold, route, changes } from '../../client/src/lib/graphAlgo.ts';

const app = createApp();
let owner, admin, granted, alice, bob, carol, dave, dm, grp, grp2, general;
const SECRET = 'top secret graph body that must never appear in the response';
const DAY = 86400000;

const post = (u, conv, body, extra = {}) => u.agent.post(`/api/conversations/${conv.id}/messages`).send({ body, ...extra });
const react = (u, conv, mid, emoji = '👍') => u.agent.post(`/api/conversations/${conv.id}/messages/${mid}/reactions`).send({ emoji });
const graph = async (u, qs = '') => { clearGraphCache(); return u.agent.get(`/api/admin/graph${qs}`); };
const edge = (body, type, s, t) => body.edges.find((e) => e.type === type && e.source === s && e.target === t);
const pair = (a, b) => [Math.min(a, b), Math.max(a, b)];

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'grown' });
  admin = await makeUser(app, { prefix: 'gradm' });
  granted = await makeUser(app, { prefix: 'grgra' });
  alice = await makeUser(app, { prefix: 'grali', displayName: 'Alice' });
  bob = await makeUser(app, { prefix: 'grbob', displayName: 'Bob' });
  carol = await makeUser(app, { prefix: 'grcar', displayName: 'Carol' });
  dave = await makeUser(app, { prefix: 'grdav', displayName: 'Dave' });
  await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' });
  await owner.agent.patch(`/api/admin/users/${granted.user.id}`).send({ role: 'mod' });
  general = db.prepare("SELECT id FROM conversations WHERE global_kind = 'general'").get();

  dm = (await alice.agent.post('/api/conversations').send({ type: 'dm', userId: bob.user.id })).body.conversation;
  grp = (await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Study', memberIds: [bob.user.id, carol.user.id] })).body.conversation;
  grp2 = (await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Band', memberIds: [bob.user.id] })).body.conversation;

  const m1 = (await post(alice, dm, SECRET)).body.message;
  await post(bob, dm, 'reply one', { replyToId: m1.id });
  await post(bob, dm, 'reply two', { replyToId: m1.id });
  await post(alice, dm, `hi @${bob.user.username}`);
  const g1 = (await post(carol, grp, 'carol in study')).body.message;
  await post(alice, grp, 'answer', { replyToId: g1.id });
  await react(alice, grp, g1.id, '👍');
  await react(alice, grp, g1.id, '❤️');
  await react(bob, grp, g1.id, '👍');
  // Global channel: counts for replies, mentions and reactions, never for group co-membership.
  if (general) {
    const gm = (await post(dave, general, 'hello everyone')).body.message;
    await post(carol, general, `welcome @${dave.user.username}`, { replyToId: gm.id });
  }
  // An old interaction (100 days ago): only the 'all' window sees it.
  const old = Date.now() - 100 * DAY;
  const om = Number(db.prepare(`INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, 'old', ?, 'user')`).run(grp.id, carol.user.id, old).lastInsertRowid);
  db.prepare(`INSERT INTO messages (conversation_id, user_id, body, reply_to_id, created_at, kind) VALUES (?, ?, 'old reply', ?, ?, 'user')`).run(grp.id, bob.user.id, om, old + 1000);
  db.prepare('DELETE FROM audit_log WHERE action = ?').run('graph.view');
});

beforeEach(() => clearGraphCache());

describe('access', () => {
  it('is off for admins and mods by default; the owner and anyone granted it see the same graph', async () => {
    const a = await graph(admin);
    expect(a.status).toBe(403);
    expect(a.body.permission).toBe('view_user_graph');
    expect((await graph(granted)).status).toBe(403);
    expect((await graph(alice)).status).toBe(403);
    const o = await graph(owner);
    expect(o.status).toBe(200);

    const before = defaultRolePermissions();
    setSetting('role_permissions', { admin: before.admin, mod: [...before.mod, 'view_user_graph'] });
    try {
      const g = await graph(granted);
      expect(g.status).toBe(200);
      expect(g.body.edges).toEqual(o.body.edges);
      expect(g.body.nodes.length).toBe(o.body.nodes.length);
    } finally {
      setSetting('role_permissions', before);
    }
    expect((await graph(granted)).status).toBe(403);
  });

  it('can be granted through a custom role', async () => {
    const role = (await owner.agent.post('/api/admin/custom-roles').send({ name: 'Cartographer', symbol: '★', color: '#3366ff', permissions: ['view_user_graph'] })).body.role;
    expect(role?.id).toBeTruthy();
    expect((await owner.agent.post(`/api/admin/users/${dave.user.id}/custom-roles`).send({ roleId: role.id })).status).toBeLessThan(300);
    expect((await graph(dave)).status).toBe(200);
    await owner.agent.delete(`/api/admin/users/${dave.user.id}/custom-roles/${role.id}`);
    await owner.agent.delete(`/api/admin/custom-roles/${role.id}`);
    expect((await graph(dave)).status).toBe(403);
  });

  it('400s a bad window', async () => {
    expect((await graph(owner, '?window=5d')).status).toBe(400);
  });
});

describe('edges', () => {
  it('counts groups (non-global only), DMs, replies, mentions and reactions with direction', async () => {
    const r = (await graph(owner, '?window=30d')).body;
    const A = alice.user.id, B = bob.user.id, C = carol.user.id, D = dave.user.id;
    // groups: Alice & Bob share Study and Band; Alice & Carol and Bob & Carol share Study.
    expect(edge(r, 'group', ...pair(A, B))).toMatchObject({ weight: 2, directed: false });
    expect(edge(r, 'group', ...pair(A, C)).weight).toBe(1);
    expect(edge(r, 'group', ...pair(B, C)).weight).toBe(1);
    // #general / the Suggestion box never produce group links: Dave is in no private group.
    expect(r.edges.filter((e) => e.type === 'group' && (e.source === D || e.target === D))).toHaveLength(0);
    expect(r.edges.filter((e) => e.type === 'group' && (e.source === owner.user.id || e.target === owner.user.id))).toHaveLength(0);
    // DM: 4 messages exchanged.
    expect(edge(r, 'dm', ...pair(A, B))).toMatchObject({ weight: 4, directed: false });
    // replies are directed: Bob -> Alice twice, Alice -> Carol once, Carol -> Dave in #general.
    expect(edge(r, 'reply', B, A)).toMatchObject({ weight: 2, directed: true });
    expect(edge(r, 'reply', A, B)).toBeUndefined();
    expect(edge(r, 'reply', A, C).weight).toBe(1);
    if (general) expect(edge(r, 'reply', C, D).weight).toBe(1);
    // mentions: Alice -> Bob; Carol -> Dave (global channel still counts).
    expect(edge(r, 'mention', A, B)).toMatchObject({ weight: 1, directed: true });
    expect(edge(r, 'mention', B, A)).toBeUndefined();
    if (general) expect(edge(r, 'mention', C, D).weight).toBe(1);
    // reactions: Alice reacted twice to Carol, Bob once.
    expect(edge(r, 'reaction', A, C).weight).toBe(2);
    expect(edge(r, 'reaction', B, C).weight).toBe(1);
    expect(edge(r, 'reaction', C, A)).toBeUndefined();
  });

  it('applies the time window to message-based links only', async () => {
    const B = bob.user.id, C = carol.user.id;
    const w30 = (await graph(owner, '?window=30d')).body;
    const all = (await graph(owner, '?window=all')).body;
    const w7 = (await graph(owner, '?window=7d')).body;
    expect(edge(w30, 'reply', B, C)).toBeUndefined();
    expect(edge(all, 'reply', B, C).weight).toBe(1);
    expect(w30.since).toBeGreaterThan(Date.now() - 31 * DAY);
    expect(all.since).toBeNull();
    // group membership ignores the window
    expect(edge(w7, 'group', ...pair(alice.user.id, B)).weight).toBe(2);
    const carolAll = all.nodes.find((n) => n.id === C);
    const carol30 = w30.nodes.find((n) => n.id === C);
    expect(carolAll.messages).toBe(carol30.messages + 1);
  });

  it('returns nodes with roles, flags and a UTC 7x24 heatmap, and never any message text', async () => {
    const res = await graph(owner);
    const r = res.body;
    const a = r.nodes.find((n) => n.id === alice.user.id);
    expect(a).toMatchObject({ displayName: 'Alice', role: 'user', banned: false, suspended: false });
    expect(a.messages).toBe(3);
    expect(a.heatmap).toHaveLength(7);
    expect(a.heatmap[0]).toHaveLength(24);
    expect(a.heatmap.flat().reduce((x, y) => x + y, 0)).toBe(3);
    expect(r.timezone).toBe('UTC');
    expect(r.nodes.find((n) => n.id === owner.user.id).role).toBe('owner');
    const text = JSON.stringify(r);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('reply one');
    expect(text).not.toContain('"body"');
    expect(text).not.toContain('👍');
    for (const e of r.edges) expect(e).not.toHaveProperty('body');
    for (const n of r.nodes) expect(n).not.toHaveProperty('body');
  });
});

describe('cache, refresh and audit', () => {
  it('serves a cached graph for repeat views, recomputes on refresh at most every 30s', async () => {
    clearGraphCache();
    const first = (await owner.agent.get('/api/admin/graph?window=90d')).body;
    expect(first.cached).toBe(false);
    const second = (await owner.agent.get('/api/admin/graph?window=90d')).body;
    expect(second.cached).toBe(true);
    expect(second.generatedAt).toBe(first.generatedAt);
    const again = await owner.agent.get('/api/admin/graph?window=90d&refresh=1');
    expect(again.status).toBe(429);
    expect(again.body.retryAfter).toBeGreaterThan(0);
  });

  it('logs every view with the window and filters', async () => {
    db.prepare('DELETE FROM audit_log WHERE action = ?').run('graph.view');
    await owner.agent.get('/api/admin/graph?window=7d&types=reply,mention&minWeight=2&focus=' + alice.user.id);
    await owner.agent.get('/api/admin/graph?window=7d');
    const rows = db.prepare(`SELECT * FROM audit_log WHERE action = 'graph.view' ORDER BY id`).all();
    expect(rows).toHaveLength(2);
    expect(rows[0].admin_id).toBe(owner.user.id);
    expect(JSON.parse(rows[0].details)).toMatchObject({ window: '7d', types: ['reply', 'mention'], minWeight: 2, focus: alice.user.id });
    expect(JSON.parse(rows[1].details).cached).toBe(true);
    // refused viewers leave no graph.view entry
    await admin.agent.get('/api/admin/graph');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'graph.view'`).get().n).toBe(2);
  });
});

// ---------- algorithms (client/src/lib/graphAlgo.ts) ----------

const E = (type, source, target, weight = 1, directed = type !== 'group' && type !== 'dm') => ({ type, source, target, weight, directed });

describe('graph algorithms', () => {
  // Two triangles {1,2,3} and {4,5,6} joined by one weak link 3-4.
  const ids = [1, 2, 3, 4, 5, 6];
  const typed = [E('group', 1, 2, 3), E('group', 1, 3, 3), E('group', 2, 3, 3), E('group', 4, 5, 3), E('group', 4, 6, 3), E('group', 5, 6, 3), E('reply', 3, 4, 1)];

  it('combines types and directions into one undirected weight per pair', () => {
    const c = combine([E('reply', 1, 2, 5), E('reply', 2, 1, 2), E('dm', 2, 1, 4), E('mention', 3, 3, 9)]);
    expect(c).toEqual([{ a: 1, b: 2, weight: 11 }]);
  });

  it('Louvain finds the two obvious clusters, deterministically', () => {
    const comm = louvain(ids, combine(typed));
    expect(comm.get(1)).toBe(comm.get(2));
    expect(comm.get(2)).toBe(comm.get(3));
    expect(comm.get(4)).toBe(comm.get(5));
    expect(comm.get(5)).toBe(comm.get(6));
    expect(comm.get(1)).not.toBe(comm.get(4));
    expect(new Set(comm.values()).size).toBe(2);
    expect(comm.get(1)).toBe(0); // numbering: equal sizes -> the cluster with the smallest member first
    expect(louvain(ids, combine(typed))).toEqual(comm);
    expect(modularity(ids, combine(typed), comm)).toBeGreaterThan(0.3);
  });

  it('isolated people get their own community', () => {
    const comm = louvain([1, 2, 3, 9], combine([E('group', 1, 2), E('group', 2, 3)]));
    expect(comm.get(9)).not.toBe(comm.get(1));
    expect(new Set(comm.values()).size).toBe(2);
  });

  it('Brandes gives the bridge nodes the highest score', () => {
    const b = betweenness(ids, combine(typed));
    const score = (id) => b.get(id).raw;
    // 3 and 4 sit on every path between the triangles: the 6 pairs {1,2} x {4,5,6} pass through 3 (and {1,2,3} x {5,6} through 4).
    expect(score(3)).toBeCloseTo(6);
    expect(score(4)).toBeCloseTo(6);
    for (const id of [1, 2, 5, 6]) expect(score(id)).toBeCloseTo(0);
    expect(b.get(3).normalized).toBeCloseTo(6 / 10);
  });

  it('Brandes: the middle of a path and the centre of a star', () => {
    const path = betweenness([1, 2, 3], [{ a: 1, b: 2, weight: 1 }, { a: 2, b: 3, weight: 1 }]);
    expect(path.get(2).raw).toBeCloseTo(1);
    expect(path.get(2).normalized).toBeCloseTo(1);
    const star = betweenness([0, 1, 2, 3, 4], [1, 2, 3, 4].map((x) => ({ a: 0, b: x, weight: 1 })));
    expect(star.get(0).raw).toBeCloseTo(6);
    // A strong detour beats a weak direct link: 1-3 weight 1 (distance 1) vs 1-2-3 weights 10 (distance 0.2).
    const detour = betweenness([1, 2, 3], [{ a: 1, b: 3, weight: 1 }, { a: 1, b: 2, weight: 10 }, { a: 2, b: 3, weight: 10 }]);
    expect(detour.get(2).raw).toBeCloseTo(1);
    // Two equal shortest paths split the credit.
    const square = betweenness([1, 2, 3, 4], [{ a: 1, b: 2, weight: 1 }, { a: 2, b: 3, weight: 1 }, { a: 3, b: 4, weight: 1 }, { a: 4, b: 1, weight: 1 }]);
    expect(square.get(2).raw).toBeCloseTo(0.5);
  });

  it('degrees and weighted degrees (the hub score)', () => {
    const d = degrees(ids, combine(typed));
    expect(d.get(3)).toEqual({ degree: 3, weighted: 7 });
    expect(d.get(1)).toEqual({ degree: 2, weighted: 6 });
  });

  it('reciprocity per pair, most one-sided first', () => {
    const r = reciprocity([E('reply', 10, 20, 30), E('reply', 20, 10, 4), E('reaction', 30, 40, 2), E('reaction', 40, 30, 2), E('group', 10, 30, 5)]);
    expect(r[0]).toMatchObject({ a: 10, b: 20, ab: 30, ba: 4, total: 34 });
    expect(r[0].balance).toBeCloseTo(4 / 30);
    expect(r[1]).toMatchObject({ a: 30, b: 40, ab: 2, ba: 2, balance: 1 });
    expect(r).toHaveLength(2); // undirected group links are ignored
  });

  it('top-10% threshold', () => {
    expect(topThreshold([0, 0, 5, 1, 9, 3, 2, 0, 0, 0])).toBe(9);
    expect(topThreshold([0, 0])).toBe(Infinity);
  });
});

describe('routes and changes', () => {
  const p = (a, b, weight) => ({ a, b, weight });
  it('finds the shortest route, through the strongest links', () => {
    const pairs = [p(1, 2, 1), p(2, 4, 1), p(1, 3, 9), p(3, 4, 9), p(4, 5, 1), p(6, 7, 1)];
    expect(route(pairs, 1, 5)).toEqual([1, 3, 4, 5]);
    expect(route(pairs, 5, 1)).toEqual([5, 4, 3, 1]);
    expect(route([...pairs, p(1, 4, 0.1)], 1, 4)).toEqual([1, 4]); // fewer people beats stronger links
    expect(route(pairs, 1, 7)).toBeNull(); expect(route(pairs, 1, 99)).toBeNull();
  });
  it('compares this week with the usual week and ignores small numbers and shared groups', () => {
    const e = (type, source, target, weight) => ({ type, source, target, weight, directed: type !== 'dm' && type !== 'group' });
    const week = [e('dm', 1, 2, 30), e('reply', 5, 6, 2), e('group', 1, 9, 50), e('dm', 7, 8, 10)];
    const month = [e('dm', 1, 2, 53), e('dm', 3, 4, 46), e('reply', 5, 6, 4), e('group', 1, 9, 50), e('dm', 7, 8, 43)];
    const r = changes(week, month);
    expect(r.closer.map((c) => [c.a, c.b, c.week, Math.round(c.usual)])).toEqual([[1, 2, 30, 7]]);
    expect(r.apart.map((c) => [c.a, c.b, c.week, Math.round(c.usual)])).toEqual([[3, 4, 0, 14]]);
  });
});
